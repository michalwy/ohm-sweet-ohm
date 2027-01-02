import assert from "node:assert/strict";
import { describe, test } from "node:test";

import sharp from "sharp";

import { detectFileKind, type PictureType } from "../../src/server/files/fileContent";
import { withoutHiddenData } from "../../src/server/files/pictureContent";
import {
  animation,
  gifWithHiddenData,
  HIDDEN,
  jpegMarkers,
  jpegWithHiddenData,
  plainPicture,
  pngPieces,
  pngWithHiddenData,
  webpWithHiddenData
} from "../support/pictures";

/** A picture loses its hidden data and nothing else (#910, ADR 0057 § 4). */

async function clean(bytes: Buffer) {
  const type = detectFileKind(bytes) as PictureType;
  const { parts, size } = await withoutHiddenData(type, {
    size: bytes.length,
    read: async (offset, length) => bytes.subarray(offset, offset + length)
  });
  const kept = Buffer.concat(parts.map((part) => (Buffer.isBuffer(part) ? part : bytes.subarray(part.from, part.to))));

  assert.equal(kept.length, size, "the announced size is the size");

  return kept;
}

const pixels = (bytes: Buffer) => sharp(bytes, { animated: true }).raw().toBuffer();
const shown = (bytes: Buffer) => sharp(bytes).autoOrient().raw().toBuffer({ resolveWithObject: true });

async function assertClean(original: Buffer, orientation?: number) {
  assert.ok(original.includes(HIDDEN), "the picture has something to lose");

  const kept = await clean(original);

  assert.ok(!kept.includes(HIDDEN), "nothing hidden is left");

  const before = await sharp(original).metadata();
  const after = await sharp(kept).metadata();

  assert.equal(after.xmp, undefined);
  assert.equal(after.iptc, undefined);
  assert.equal(after.orientation, orientation);
  assert.ok(orientation ? after.exif!.length <= 32 : !after.exif, "only the way round");
  assert.deepEqual([after.width, after.height, after.format], [before.width, before.height, before.format]);
  assert.ok((await pixels(original)).equals(await pixels(kept)), "every pixel is as it was");
  assert.ok((await shown(original)).data.equals((await shown(kept)).data), "and shown the same way round");
  // Nothing more to take away the second time.
  assert.ok((await clean(kept)).equals(kept));

  return kept;
}

const refuses = (bytes: Buffer, code: string) =>
  assert.rejects(clean(bytes), (error: { code?: string }) => error.code === code);

describe("hidden data of a picture (#910)", () => {
  for (const progressive of [false, true]) {
    test(`goes from a ${progressive ? "progressive " : ""}JPEG, with what is behind its end`, async () => {
      const kept = await assertClean(await jpegWithHiddenData({ progressive }));

      assert.deepEqual([...kept.subarray(-2)], [0xff, 0xd9]);
      assert.ok(jpegMarkers(kept).every((marker) => marker === 0xe0 || marker < 0xe0), "no piece of an application but JFIF");
    });
  }

  test("goes from a PNG, a WebP of both kinds and a GIF", async () => {
    await assertClean(await pngWithHiddenData());
    await assertClean(await webpWithHiddenData());
    await assertClean(await webpWithHiddenData({ lossless: true }));
    await assertClean(await gifWithHiddenData());
  });

  test("the way round stays, all eight of them", async () => {
    for (let orientation = 2; orientation <= 8; orientation += 1) {
      await assertClean(await jpegWithHiddenData({ orientation }), orientation);
    }

    await assertClean(await pngWithHiddenData({ orientation: 6 }), 6);
    await assertClean(await webpWithHiddenData({ orientation: 6 }), 6);
  });

  test("the way round of a PNG is found behind the picture as well", async () => {
    const pieces = pngPieces(await pngWithHiddenData({ orientation: 6 }));
    const late = [...pieces.filter(({ type }) => !["eXIf", "IEND"].includes(type)), ...pieces.filter(({ type }) => type === "eXIf"), ...pieces.filter(({ type }) => type === "IEND")];
    const kept = await clean(Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), ...late.map(({ bytes }) => bytes)]));

    assert.equal((await sharp(kept).metadata()).orientation, 6);
  });

  test("colours stay: the profile of a JPEG, a PNG and a WebP", async () => {
    const jpeg = await assertClean(await jpegWithHiddenData({ icc: true }));

    assert.ok((await sharp(jpeg).metadata()).icc);

    for (const format of ["png", "webp"] as const) {
      const made = await plainPicture().withIccProfile("p3").toFormat(format).toBuffer();
      const kept = await clean(made);

      assert.ok((await sharp(made).metadata()).icc!.equals((await sharp(kept).metadata()).icc!), format);
    }
  });

  test("a JPEG in four colours keeps the note on how they are written", async () => {
    const cmyk = await plainPicture().toColourspace("cmyk").jpeg().toBuffer();
    const kept = await clean(cmyk);

    assert.ok(jpegMarkers(cmyk).includes(0xee), "the picture has the note");
    assert.ok(jpegMarkers(kept).includes(0xee));
    assert.ok((await pixels(cmyk)).equals(await pixels(kept)));
  });

  test("an animation goes on moving, as often and as fast", async () => {
    for (const format of ["gif", "webp"] as const) {
      const moving = await animation(format);
      const kept = await clean(moving);
      const [before, after] = await Promise.all([moving, kept].map((bytes) => sharp(bytes, { animated: true }).metadata()));

      assert.equal(after.pages, 2, format);
      assert.deepEqual([after.delay, after.loop], [before.delay, before.loop], format);
      assert.ok((await pixels(moving)).equals(await pixels(kept)), format);
    }
  });

  test("a PNG keeps only what it is known to need, and its checksums are right", async () => {
    const kept = await clean(await pngWithHiddenData({ orientation: 3 }));

    assert.deepEqual([...new Set(pngPieces(kept).map(({ type }) => type))], ["IHDR", "iCCP", "pHYs", "eXIf", "IDAT", "IEND"]);
  });
});

describe("a picture that is not taken (#910)", () => {
  test("one over the pixel limit, told from its header alone", async () => {
    const jpeg = await plainPicture().jpeg().toBuffer();
    const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]));

    jpeg.writeUInt16BE(9000, frame + 5);
    jpeg.writeUInt16BE(9000, frame + 7);
    await refuses(jpeg, "picture-too-many-pixels");

    const png = await plainPicture().png().toBuffer();
    png.writeUInt32BE(60_000, 16);
    png.writeUInt32BE(60_000, 20);
    await refuses(png, "picture-too-many-pixels");

    const gif = await plainPicture().gif().toBuffer();
    gif.writeUInt16LE(60_000, 6);
    gif.writeUInt16LE(60_000, 8);
    await refuses(gif, "picture-too-many-pixels");

    const webp = await plainPicture().webp().toBuffer();
    webp.writeUInt16LE(16_000, 26);
    webp.writeUInt16LE(16_000, 28);
    await refuses(webp, "picture-too-many-pixels");

    const lossless = await plainPicture().webp({ lossless: true }).toBuffer();
    lossless.writeUInt32LE(0x0fffffff, 21);
    await refuses(lossless, "picture-too-many-pixels");
  });

  test("one of exactly the limit is taken", async () => {
    const png = await plainPicture().png().toBuffer();

    png.writeUInt32BE(8192, 16);
    png.writeUInt32BE(6144, 20);
    await clean(png);
    png.writeUInt32BE(6145, 20);
    await refuses(png, "picture-too-many-pixels");
  });

  test("one that breaks off, wherever it does, or that is none", async () => {
    for (const whole of [await plainPicture().png().toBuffer(), await plainPicture().webp().toBuffer()]) {
      for (const length of [16, 20, 40, whole.length - 20]) {
        await refuses(whole.subarray(0, length), "picture-unreadable");
      }
    }

    const jpeg = await plainPicture().jpeg().toBuffer();
    const gif = await plainPicture().gif().toBuffer();

    for (const length of [16, 30, 200]) {
      await refuses(jpeg.subarray(0, length), "picture-unreadable");
      await refuses(gif.subarray(0, length), "picture-unreadable");
    }

    await refuses(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), "picture-unreadable");
  });

  test("damage at any place is refused or taken, and never anything else", async () => {
    const pictures = [
      await jpegWithHiddenData({ orientation: 6 }),
      await pngWithHiddenData({ orientation: 6 }),
      await webpWithHiddenData({ orientation: 6 }),
      await gifWithHiddenData()
    ];

    for (const picture of pictures) {
      for (let at = 12; at < picture.length; at += 7) {
        const damaged = Buffer.from(picture);

        damaged[at] ^= 0xff;
        await clean(damaged).catch((error: { name?: string }) => assert.equal(error.name, "StoredFileError", `at ${at}`));
      }
    }
  });
});
