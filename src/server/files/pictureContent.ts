import { crc32 } from "node:zlib";

import type { PictureType } from "./fileContent";
import { PICTURE_MAX_PIXELS, StoredFileError } from "./storedFileError";

/**
 * A picture without its hidden data (#910, ADR 0057 § 4): where it was taken, with what, by whom, and
 * whatever else a program left in it.
 *
 * The picture is not decoded and not written anew, so it loses nothing. Its file is read as the list of
 * pieces it is, and only the pieces that are needed to show it are taken: **what is not known to be needed
 * goes**, and so does everything behind the end of the picture, where phones put a second one. Of the hidden
 * data only the way round the picture is shown stays, written anew and alone.
 *
 * It also finds how many pixels there are, before anything decodes them. Pure apart from `read`.
 */

/** The file as it came, read piece by piece. */
export type PictureSource = {
  size: number;
  /** The bytes from `offset` on, fewer than `length` only at the end of the file. */
  read(offset: number, length: number): Promise<Buffer>;
};

/** What the kept picture is put together from: pieces of the file, and bytes written anew. */
export type PicturePart = { from: number; to: number } | Buffer;

/** More pieces than any real picture falls into. */
const MAX_PARTS = 20_000;
const WINDOW_BYTES = 64 * 1024;
/** As much of an Exif block as is looked at; the way round stands near its beginning. */
const EXIF_READ_BYTES = 64 * 1024;

const unreadable = () => new StoredFileError("picture-unreadable");

export async function withoutHiddenData(
  type: PictureType,
  source: PictureSource
): Promise<{ parts: PicturePart[]; size: number }> {
  const file = new PictureFile(source);
  const parts = new PartList();

  await READERS[type](file, parts);

  return { parts: parts.list, size: parts.size };
}

const READERS: Record<PictureType, (file: PictureFile, parts: PartList) => Promise<void>> = {
  "image/jpeg": readJpeg,
  "image/png": readPng,
  "image/webp": readWebp,
  "image/gif": readGif
};

class PictureFile {
  private window: { offset: number; bytes: Buffer } = { offset: 0, bytes: Buffer.alloc(0) };

  constructor(private readonly source: PictureSource) {}

  get size() {
    return this.source.size;
  }

  /** Exactly these bytes; a picture that ends before them is damaged. */
  async bytes(offset: number, length: number): Promise<Buffer> {
    if (offset < 0 || offset + length > this.size) {
      throw unreadable();
    }

    const { window } = this;

    if (offset < window.offset || offset + length > window.offset + window.bytes.length) {
      this.window = { offset, bytes: await this.source.read(offset, Math.max(length, WINDOW_BYTES)) };
    }

    const start = offset - this.window.offset;
    const found = this.window.bytes.subarray(start, start + length);

    if (found.length !== length) {
      throw unreadable();
    }

    return found;
  }

  /** Where the next byte of this value is, or the end of the file. */
  async find(value: number, from: number): Promise<number> {
    for (let offset = from; offset < this.size; ) {
      // The rest of what is read already, and only then more: this is asked thousands of times in a row.
      await this.bytes(offset, 1);

      const rest = this.window.bytes.subarray(offset - this.window.offset);
      const found = rest.indexOf(value);

      if (found >= 0) {
        return offset + found;
      }

      offset += rest.length;
    }

    return this.size;
  }
}

class PartList {
  readonly list: PicturePart[] = [];
  size = 0;

  keep(from: number, to: number) {
    const last = this.list.at(-1);

    this.size += to - from;

    if (last && !Buffer.isBuffer(last) && last.to === from) {
      last.to = to;
    } else {
      this.push({ from, to });
    }
  }

  write(bytes: Buffer) {
    this.size += bytes.length;
    this.push(bytes);
  }

  /** A place for something that is found only later. */
  reserve(): (bytes: Buffer) => void {
    this.push(Buffer.alloc(0));

    const index = this.list.length - 1;

    return (bytes) => {
      this.size += bytes.length;
      this.list[index] = bytes;
    };
  }

  private push(part: PicturePart) {
    if (this.list.length >= MAX_PARTS) {
      throw unreadable();
    }

    this.list.push(part);
  }
}

function checkPixels(width: number, height: number) {
  if (width < 1 || height < 1) {
    throw unreadable();
  }

  if (width * height > PICTURE_MAX_PIXELS) {
    throw new StoredFileError("picture-too-many-pixels");
  }
}

// --- The way round a picture is shown (Exif, tag 0x0112) ----------------------------------------------------

const EXIF_HEADER = Buffer.from("Exif\0\0", "latin1");
const ORIENTATION_TAG = 0x0112;

/** 2 to 8 when the picture is to be turned or mirrored; null when it is shown as it is, or nothing is said. */
function readOrientation(exif: Buffer): number | null {
  const tiff = exif.subarray(0, 6).equals(EXIF_HEADER) ? exif.subarray(6) : exif;
  const order = tiff.toString("latin1", 0, 2);

  if (tiff.length < 14 || (order !== "II" && order !== "MM")) {
    return null;
  }

  const u16 = (at: number) => (order === "II" ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const u32 = (at: number) => (order === "II" ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  const directory = u32(4);

  if (u16(2) !== 42 || directory + 2 > tiff.length) {
    return null;
  }

  const count = u16(directory);

  for (let index = 0; index < count; index += 1) {
    const entry = directory + 2 + index * 12;

    if (entry + 12 > tiff.length) {
      return null;
    }

    if (u16(entry) === ORIENTATION_TAG) {
      const value = u16(entry + 8);

      return u16(entry + 2) === 3 && value >= 2 && value <= 8 ? value : null;
    }
  }

  return null;
}

/** The smallest Exif block that says only the way round. */
function orientationTiff(orientation: number): Buffer {
  const tiff = Buffer.alloc(26);

  tiff.write("II", 0, "latin1");
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(ORIENTATION_TAG, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(orientation, 18);

  return tiff;
}

// --- JPEG ---------------------------------------------------------------------------------------------------

/** Frames, each with the size of the picture. 0xC4, 0xC8 and 0xCC are not among them. */
const isFrame = (marker: number) => marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
/** Tables a picture is decoded with: Huffman, arithmetic, quantization, line count, restart interval. */
const JPEG_TABLES = new Set([0xc4, 0xcc, 0xdb, 0xdc, 0xdd]);
const JPEG_START = 0xd8;
const JPEG_END = 0xd9;
const JPEG_SCAN = 0xda;
const JPEG_JFIF = 0xe0;
const JPEG_EXIF = 0xe1;
const JPEG_ICC = 0xe2;
const JPEG_ADOBE = 0xee;
const ICC_HEADER = Buffer.from("ICC_PROFILE\0", "latin1");

function jpegSegment(marker: number, payload: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);

  head.writeUInt16BE(payload.length + 2, 2);

  return Buffer.concat([head, payload]);
}

async function readJpeg(file: PictureFile, parts: PartList) {
  parts.keep(0, 2);

  let offset = 2;
  let hasFrame = false;
  let hasScan = false;
  let hasOrientation = false;

  for (;;) {
    // Stray bytes between two pieces belong to none, and are left out.
    const start = await file.find(0xff, offset);

    if (start + 1 >= file.size) {
      break;
    }

    const marker = (await file.bytes(start + 1, 1))[0];

    if (marker === 0xff) {
      offset = start + 1;
      continue;
    }

    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset = start + 2;
      continue;
    }

    if (marker === JPEG_END) {
      break;
    }

    if (marker === JPEG_START) {
      throw unreadable();
    }

    const length = (await file.bytes(start + 2, 2)).readUInt16BE(0);
    const end = start + 2 + length;

    if (length < 2 || end > file.size) {
      throw unreadable();
    }

    const payload = (most: number) => file.bytes(start + 4, Math.min(length - 2, most));

    offset = end;

    if (isFrame(marker)) {
      const frame = await payload(5);

      if (hasFrame || frame.length < 5) {
        throw unreadable();
      }

      checkPixels(frame.readUInt16BE(3), frame.readUInt16BE(1));
      hasFrame = true;
      parts.keep(start, end);
    } else if (marker === JPEG_SCAN) {
      if (!hasFrame) {
        throw unreadable();
      }

      hasScan = true;
      offset = await endOfScan(file, end);
      parts.keep(start, offset);
    } else if (JPEG_TABLES.has(marker)) {
      parts.keep(start, end);
    } else if (marker === JPEG_JFIF) {
      const jfif = Buffer.from(await payload(12));

      // The density of the picture, without the small picture that may follow it.
      if (jfif.length === 12 && jfif.toString("latin1", 0, 5) === "JFIF\0") {
        parts.write(jpegSegment(marker, Buffer.concat([jfif, Buffer.alloc(2)])));
      }
    } else if (marker === JPEG_EXIF && !hasOrientation) {
      const exif = await payload(length);
      const orientation = exif.subarray(0, 6).equals(EXIF_HEADER) ? readOrientation(exif) : null;

      if (orientation !== null) {
        hasOrientation = true;
        parts.write(jpegSegment(marker, Buffer.concat([EXIF_HEADER, orientationTiff(orientation)])));
      }
    } else if (marker === JPEG_ICC) {
      // Its colours.
      if ((await payload(ICC_HEADER.length)).equals(ICC_HEADER)) {
        parts.keep(start, end);
      }
    } else if (marker === JPEG_ADOBE) {
      // How its colours are written.
      const adobe = await payload(12);

      if (adobe.length === 12 && adobe.toString("latin1", 0, 5) === "Adobe") {
        parts.write(jpegSegment(marker, Buffer.from(adobe)));
      }
    }
  }

  if (!hasScan) {
    throw unreadable();
  }

  parts.write(Buffer.from([0xff, JPEG_END]));
}

/** Where the next piece begins: the first marker that is neither a stuffed byte nor a restart. */
async function endOfScan(file: PictureFile, from: number): Promise<number> {
  for (let offset = from; ; ) {
    const found = await file.find(0xff, offset);

    if (found + 1 >= file.size) {
      return found;
    }

    const next = (await file.bytes(found + 1, 1))[0];

    if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
      offset = found + 2;
    } else if (next === 0xff) {
      offset = found + 1;
    } else {
      return found;
    }
  }
}

// --- PNG ----------------------------------------------------------------------------------------------------

/** The picture, its animation, its colours and its density. */
const PNG_KEPT = new Set([
  ...["IHDR", "PLTE", "IDAT", "tRNS", "acTL", "fcTL", "fdAT"],
  ...["cHRM", "gAMA", "iCCP", "sBIT", "sRGB", "cICP", "mDCV", "mDCv", "cLLI", "cLLi", "bKGD", "pHYs"]
]);

function pngChunk(type: string, data: Buffer): Buffer {
  const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const chunk = Buffer.alloc(typed.length + 8);

  chunk.writeUInt32BE(data.length, 0);
  typed.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(typed), typed.length + 4);

  return chunk;
}

async function readPng(file: PictureFile, parts: PartList) {
  parts.keep(0, 8);

  let orientation: number | null = null;
  // Before the picture itself, wherever it stood: some programs look for it only there.
  let writeOrientation: ((chunk: Buffer) => void) | null = null;

  for (let offset = 8; ; ) {
    const head = await file.bytes(offset, 8);
    const length = head.readUInt32BE(0);
    const type = head.toString("latin1", 4, 8);
    const end = offset + 12 + length;

    if (end > file.size || (offset === 8) !== (type === "IHDR")) {
      throw unreadable();
    }

    if (type === "IHDR") {
      const size = await file.bytes(offset + 8, 8);

      checkPixels(size.readUInt32BE(0), size.readUInt32BE(4));
    }

    if (type === "IEND") {
      if (!writeOrientation) {
        throw unreadable();
      }

      if (orientation !== null) {
        writeOrientation(pngChunk("eXIf", orientationTiff(orientation)));
      }

      parts.write(pngChunk("IEND", Buffer.alloc(0)));
      return;
    }

    if (type === "eXIf") {
      orientation ??= readOrientation(await file.bytes(offset + 8, Math.min(length, EXIF_READ_BYTES)));
    } else if (PNG_KEPT.has(type)) {
      if (type === "IDAT") {
        writeOrientation ??= parts.reserve();
      }

      parts.keep(offset, end);
    } else if (/^[A-Z]/.test(type)) {
      // One that cannot be left out, and that nobody knows.
      throw unreadable();
    }

    offset = end;
  }
}

// --- WebP ---------------------------------------------------------------------------------------------------

const WEBP_KEPT = new Set(["VP8 ", "VP8L", "ALPH", "ANIM", "ANMF", "ICCP"]);
const WEBP_EXIF_FLAG = 0x08;
const WEBP_XMP_FLAG = 0x04;

type WebpChunk = { type: string; data: number; length: number; end: number };

async function webpChunk(file: PictureFile, offset: number, limit: number): Promise<WebpChunk> {
  if (offset + 8 > limit) {
    throw unreadable();
  }

  const head = await file.bytes(offset, 8);
  const length = head.readUInt32LE(4);
  const data = offset + 8;

  if (data + length > limit) {
    throw unreadable();
  }

  // Padded to an even length, which the last one of some files is not.
  return { type: head.toString("latin1", 0, 4), data, length, end: Math.min(data + length + (length % 2), limit) };
}

async function readWebp(file: PictureFile, parts: PartList) {
  const limit = 8 + (await file.bytes(4, 4)).readUInt32LE(0);

  if (limit > file.size) {
    throw unreadable();
  }

  const body = new PartList();
  const extended = { header: null as Buffer | null, orientation: null as number | null };
  let hasPicture = false;

  for (let offset = 12; offset < limit; ) {
    const chunk = await webpChunk(file, offset, limit);

    if (chunk.type === "VP8X") {
      if (offset !== 12 || chunk.length < 10) {
        throw unreadable();
      }

      extended.header = Buffer.from(await file.bytes(chunk.data, 10));
      checkPixels(extended.header.readUIntLE(4, 3) + 1, extended.header.readUIntLE(7, 3) + 1);
    } else if (chunk.type === "EXIF") {
      extended.orientation ??= readOrientation(
        await file.bytes(chunk.data, Math.min(chunk.length, EXIF_READ_BYTES))
      );
    } else if (WEBP_KEPT.has(chunk.type)) {
      await checkWebpPixels(file, chunk);
      hasPicture ||= chunk.type.startsWith("VP8") || chunk.type === "ANMF";
      body.keep(offset, chunk.end);

      if ((chunk.end - offset) % 2) {
        body.write(Buffer.alloc(1));
      }
    }

    offset = chunk.end;
  }

  if (!hasPicture) {
    throw unreadable();
  }

  const { header, orientation } = extended;
  const head: Buffer[] = [];
  const tail: Buffer[] = [];

  if (header) {
    header[0] &= ~(WEBP_EXIF_FLAG | WEBP_XMP_FLAG);

    if (orientation !== null) {
      header[0] |= WEBP_EXIF_FLAG;
      tail.push(webpPiece("EXIF", orientationTiff(orientation)));
    }

    head.push(webpPiece("VP8X", header));
  }

  const size = [...head, ...tail].reduce((sum, { length }) => sum + length, body.size) + 4;
  const riff = Buffer.from("RIFF\0\0\0\0WEBP", "latin1");

  riff.writeUInt32LE(size, 4);
  parts.write(Buffer.concat([riff, ...head]));
  body.list.forEach((part) => (Buffer.isBuffer(part) ? parts.write(part) : parts.keep(part.from, part.to)));
  tail.forEach((piece) => parts.write(piece));
}

/** `data` is of an even length. */
function webpPiece(type: string, data: Buffer): Buffer {
  const head = Buffer.from(`${type}\0\0\0\0`, "latin1");

  head.writeUInt32LE(data.length, 4);

  return Buffer.concat([head, data]);
}

/** The pixels a piece says it has itself: what decodes it goes by these. */
async function checkWebpPixels(file: PictureFile, chunk: WebpChunk): Promise<void> {
  if (chunk.type === "VP8 ") {
    const head = await file.bytes(chunk.data, 10);

    checkPixels(head.readUInt16LE(6) & 0x3fff, head.readUInt16LE(8) & 0x3fff);
  } else if (chunk.type === "VP8L") {
    const bits = (await file.bytes(chunk.data, 5)).readUInt32LE(1);

    checkPixels((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  } else if (chunk.type === "ANMF") {
    const limit = chunk.data + chunk.length;

    for (let offset = chunk.data + 16; offset < limit; ) {
      const inner = await webpChunk(file, offset, limit);

      if (!["ALPH", "VP8 ", "VP8L"].includes(inner.type)) {
        throw unreadable();
      }

      await checkWebpPixels(file, inner);
      offset = inner.end;
    }
  }
}

// --- GIF ----------------------------------------------------------------------------------------------------

const GIF_EXTENSION = 0x21;
const GIF_PICTURE = 0x2c;
const GIF_END = 0x3b;
const GIF_TIMING = 0xf9;
const GIF_APPLICATION = 0xff;

const gifTableBytes = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 0x07) + 1) : 0);

async function readGif(file: PictureFile, parts: PartList) {
  const screen = await file.bytes(6, 7);

  checkPixels(screen.readUInt16LE(0), screen.readUInt16LE(2));

  let offset = 13 + gifTableBytes(screen[4]);
  let hasPicture = false;

  if (offset > file.size) {
    throw unreadable();
  }

  parts.keep(0, offset);

  while (offset < file.size) {
    const start = offset;
    const block = (await file.bytes(start, 1))[0];

    if (block === GIF_END) {
      break;
    }

    if (block === GIF_PICTURE) {
      const picture = await file.bytes(start + 1, 9);

      checkPixels(picture.readUInt16LE(4), picture.readUInt16LE(6));
      offset = await endOfGifBlocks(file, start + 11 + gifTableBytes(picture[8]));
      parts.keep(start, offset);
      hasPicture = true;
    } else if (block === GIF_EXTENSION) {
      const label = (await file.bytes(start + 1, 1))[0];

      offset = await endOfGifBlocks(file, start + 2);

      if (label === GIF_TIMING && offset === start + 8) {
        parts.keep(start, offset);
      } else if (label === GIF_APPLICATION) {
        const loop = await readGifLoop(file, start, offset);

        if (loop) {
          parts.write(loop);
        }
      }
    } else if (block === 0) {
      offset = start + 1;
    } else {
      throw unreadable();
    }
  }

  if (!hasPicture) {
    throw unreadable();
  }

  parts.write(Buffer.from([GIF_END]));
}

async function endOfGifBlocks(file: PictureFile, from: number): Promise<number> {
  for (let offset = from; ; ) {
    const length = (await file.bytes(offset, 1))[0];

    offset += length + 1;

    if (length === 0) {
      return offset;
    }
  }
}

/** How often an animation repeats, the one thing an application's piece says about showing the picture. */
async function readGifLoop(file: PictureFile, start: number, end: number): Promise<Buffer | null> {
  if (end - start < 19) {
    return null;
  }

  const piece = Buffer.from(await file.bytes(start, 19));
  const isLoop =
    piece[2] === 11 &&
    ["NETSCAPE2.0", "ANIMEXTS1.0"].includes(piece.toString("latin1", 3, 14)) &&
    piece[14] === 3 &&
    piece[15] === 1;

  if (!isLoop) {
    return null;
  }

  piece[18] = 0;

  return piece;
}
