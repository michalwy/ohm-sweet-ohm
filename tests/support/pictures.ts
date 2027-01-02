import sharp, { type Sharp } from "sharp";

/** Pictures with hidden data in every place a program is known to leave some (#910). Each piece of it holds `HIDDEN`. */

export const HIDDEN = "HIDDEN-52.2297N-21.0122E";

/** Wider than it is high, and not the same seen from any two sides. */
export function plainPicture(width = 64, height = 40) {
  const pixels = Buffer.alloc(width * height * 3);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      pixels.set([Math.round((x / width) * 255), Math.round((y / height) * 255), x < width / 4 && y < height / 4 ? 255 : 0], (y * width + x) * 3);
    }
  }

  return sharp(pixels, { raw: { width, height, channels: 3 } });
}

function withHidden(picture: Sharp, orientation?: number) {
  // `withMetadata` gives the colours of the web as well.
  return (orientation ? picture.withMetadata({ orientation }) : picture)
    .withExif({
      IFD0: { Make: HIDDEN, Model: HIDDEN, Artist: HIDDEN },
      IFD2: { UserComment: HIDDEN },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "52/1 13/1 47/1", GPSLongitudeRef: "E", GPSLongitude: "21/1 0/1 44/1", GPSMapDatum: HIDDEN }
    })
    .withXmp(`<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description>${HIDDEN}</rdf:Description></rdf:RDF></x:xmpmeta>`);
}

function jpegPiece(marker: number, payload: Buffer) {
  const head = Buffer.from([0xff, marker, 0, 0]);

  head.writeUInt16BE(payload.length + 2, 2);

  return Buffer.concat([head, payload]);
}

export async function jpegWithHiddenData({
  orientation,
  progressive = false,
  icc = false,
  picture = plainPicture()
}: { orientation?: number; progressive?: boolean; icc?: boolean; picture?: Sharp } = {}) {
  const made = withHidden(picture, orientation);
  const jpeg = await (icc ? made.withIccProfile("p3") : made).jpeg({ progressive, quality: 90 }).toBuffer();
  const second = await plainPicture(16, 16).withExif({ IFD0: { Make: HIDDEN } }).jpeg().toBuffer();

  return Buffer.concat([
    jpeg.subarray(0, 2),
    jpegPiece(0xe0, Buffer.concat([Buffer.from("JFIF\0\x01\x01\x01\0\x48\0\x48\x01\x01", "latin1"), Buffer.alloc(3, 7)])),
    jpegPiece(0xe2, Buffer.from(`MPF\0${HIDDEN}`, "latin1")),
    jpegPiece(0xe4, Buffer.from(HIDDEN)),
    jpegPiece(0xed, Buffer.from(`Photoshop 3.0\0${HIDDEN}`, "latin1")),
    jpegPiece(0xfe, Buffer.from(HIDDEN)),
    jpeg.subarray(2),
    // As a phone leaves it behind the end: another picture with data of its own, then a film.
    second,
    Buffer.from(`ftypmp42${HIDDEN}`)
  ]);
}

/** A PNG's pieces, each with its checksum. */
export function pngPieces(png: Buffer) {
  const pieces: { type: string; bytes: Buffer }[] = [];

  for (let offset = 8; pieces.at(-1)?.type !== "IEND"; ) {
    const end = offset + 12 + png.readUInt32BE(offset);

    pieces.push({ type: png.toString("latin1", offset + 4, offset + 8), bytes: png.subarray(offset, end) });
    offset = end;
  }

  return pieces;
}

function pngPiece(type: string, data: Buffer) {
  const head = Buffer.alloc(8);

  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");

  // The checksum is not looked at in the pieces that go.
  return Buffer.concat([head, data, Buffer.alloc(4)]);
}

export async function pngWithHiddenData({ orientation }: { orientation?: number } = {}) {
  const png = await withHidden(plainPicture(), orientation).png().toBuffer();
  const afterHeader = 8 + 25;

  return Buffer.concat([
    png.subarray(0, afterHeader),
    pngPiece("tEXt", Buffer.from(`Author\0${HIDDEN}`, "latin1")),
    pngPiece("zTXt", Buffer.from(`Comment\0\0${HIDDEN}`, "latin1")),
    pngPiece("tIME", Buffer.from([0x07, 0xea, 1, 2, 3, 4, 5])),
    pngPiece("prVt", Buffer.from(HIDDEN)),
    png.subarray(afterHeader),
    Buffer.from(HIDDEN)
  ]);
}

export async function webpWithHiddenData({ orientation, lossless = false }: { orientation?: number; lossless?: boolean } = {}) {
  const webp = await withHidden(plainPicture(), orientation).webp({ lossless }).toBuffer();
  const unknown = Buffer.concat([Buffer.from("SECR\0\0\0\0", "latin1"), Buffer.from(HIDDEN)]);

  unknown.writeUInt32LE(HIDDEN.length, 4);

  const all = Buffer.concat([webp, unknown]);

  all.writeUInt32LE(all.length - 8, 4);

  return Buffer.concat([all, Buffer.from(HIDDEN)]);
}

/** An animation of two pictures that repeats. */
export async function animation(format: "gif" | "webp") {
  const width = 48;
  const height = 32;
  const pixels = Buffer.alloc(width * height * 2 * 3);

  pixels.fill(Buffer.from([250, 20, 20]), 0, pixels.length / 2);
  pixels.fill(Buffer.from([20, 20, 250]), pixels.length / 2);

  const picture = sharp(pixels, { raw: { width, height: height * 2, channels: 3, pageHeight: height } });

  return format === "gif" ? picture.gif({ loop: 3, delay: [100, 200] }).toBuffer() : picture.webp({ loop: 3, delay: [100, 200] }).toBuffer();
}

export async function gifWithHiddenData() {
  const gif = await animation("gif");
  const afterTable = 13 + (gif[10] & 0x80 ? 3 * 2 ** ((gif[10] & 7) + 1) : 0);
  const block = (label: number, first: string) =>
    Buffer.concat([
      Buffer.from([0x21, label]),
      ...(first ? [Buffer.from([first.length]), Buffer.from(first, "latin1")] : []),
      Buffer.from([HIDDEN.length]),
      Buffer.from(HIDDEN),
      Buffer.from([0])
    ]);

  return Buffer.concat([
    gif.subarray(0, afterTable),
    block(0xfe, ""),
    block(0xff, "XMP DataXMP"),
    gif.subarray(afterTable),
    Buffer.from(HIDDEN)
  ]);
}

/** A JPEG's own pieces up to the picture, by marker. */
export function jpegMarkers(jpeg: Buffer) {
  const markers: number[] = [];

  for (let offset = 2; jpeg[offset] === 0xff; offset += 2 + jpeg.readUInt16BE(offset + 2)) {
    markers.push(jpeg[offset + 1]);

    if (jpeg[offset + 1] === 0xda) {
      break;
    }
  }

  return markers;
}
