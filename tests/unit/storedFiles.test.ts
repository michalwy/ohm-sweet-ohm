import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, mock, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";

import { errorStatusForCode } from "../../src/server/api/errorStatus";
import { detectFileKind } from "../../src/server/files/fileContent";
import { assertKey, FileStoreUnavailableError } from "../../src/server/files/fileStore";
import { keepsFiles, readFileStoreSetting, warnOfFileStoreSetting } from "../../src/server/files/fileStoreSetting";
import { SpooledUpload, takeTurns } from "../../src/server/files/spooledUpload";
import { fileTooLarge, StoredFileError } from "../../src/server/files/storedFileError";
import { plainPicture } from "../support/pictures";

/** The parts of the file store that need no database (#910, ADR 0057). */

const MB = 1024 * 1024;
const DIRECTORY = { OSO_FILE_STORE: "directory", OSO_FILE_STORE_DIRECTORY: "/somewhere/files" };
const S3 = {
  OSO_FILE_STORE: "s3",
  OSO_FILE_STORE_S3_ENDPOINT: "https://storage.example.test",
  OSO_FILE_STORE_S3_BUCKET: "workshop-files",
  OSO_FILE_STORE_S3_ACCESS_KEY_ID: "the-key",
  OSO_FILE_STORE_S3_SECRET_ACCESS_KEY: "the-secret"
};

describe("the setting of the file store (#910)", () => {
  test("is off by default, and then nothing is said", () => {
    assert.deepEqual(readFileStoreSetting({}), { setting: null, problem: null });
    assert.equal(keepsFiles({}), false);
  });

  test("a directory and an S3-compatible store", () => {
    assert.deepEqual(readFileStoreSetting(DIRECTORY).setting, {
      store: { kind: "directory", directory: "/somewhere/files" },
      maxFileBytes: 25 * MB,
      cleanUp: "on"
    });
    assert.deepEqual(readFileStoreSetting(S3).setting?.store, {
      kind: "s3",
      endpoint: "https://storage.example.test/",
      region: "us-east-1",
      bucket: "workshop-files",
      accessKeyId: "the-key",
      secretAccessKey: "the-secret"
    });
  });

  test("another limit and clean-up", () => {
    const { setting } = readFileStoreSetting({ ...DIRECTORY, OSO_FILE_MAX_MB: "40", OSO_FILE_STORE_CLEAN_UP: "off" });

    assert.deepEqual([setting?.maxFileBytes, setting?.cleanUp], [40 * MB, "off"]);
  });

  const wrong: [named: string, env: Record<string, string>][] = [
    ["OSO_FILE_STORE", { OSO_FILE_STORE: "WRONG-VALUE" }],
    ["OSO_FILE_STORE", { OSO_FILE_STORE_DIRECTORY: "/WRONG-VALUE" }],
    ["OSO_FILE_STORE", { OSO_FILE_MAX_MB: "40" }],
    ["OSO_FILE_STORE_DIRECTORY", { OSO_FILE_STORE: "directory" }],
    ["OSO_FILE_STORE_DIRECTORY", { ...DIRECTORY, OSO_FILE_STORE_DIRECTORY: "WRONG-VALUE/files" }],
    ["OSO_FILE_STORE_S3_ENDPOINT", { ...S3, OSO_FILE_STORE_S3_ENDPOINT: "" }],
    ["OSO_FILE_STORE_S3_ENDPOINT", { ...S3, OSO_FILE_STORE_S3_ENDPOINT: "WRONG-VALUE" }],
    ["OSO_FILE_STORE_S3_ENDPOINT", { ...S3, OSO_FILE_STORE_S3_ENDPOINT: "ftp://WRONG-VALUE" }],
    ["OSO_FILE_STORE_S3_ENDPOINT", { ...S3, OSO_FILE_STORE_S3_ENDPOINT: "https://me:WRONG-VALUE@storage.example.test" }],
    ["OSO_FILE_STORE_S3_BUCKET", { ...S3, OSO_FILE_STORE_S3_BUCKET: " " }],
    ["OSO_FILE_STORE_S3_BUCKET", { ...S3, OSO_FILE_STORE_S3_BUCKET: "a/WRONG-VALUE" }],
    ["OSO_FILE_STORE_S3_ACCESS_KEY_ID", { ...S3, OSO_FILE_STORE_S3_ACCESS_KEY_ID: "" }],
    ["OSO_FILE_STORE_S3_SECRET_ACCESS_KEY", { ...S3, OSO_FILE_STORE_S3_SECRET_ACCESS_KEY: "" }],
    ["OSO_FILE_STORE_CLEAN_UP", { ...DIRECTORY, OSO_FILE_STORE_CLEAN_UP: "WRONG-VALUE" }],
    ...["0", "-1", "2.5", "4097", "25MB", "WRONG-VALUE"].map(
      (value): [string, Record<string, string>] => ["OSO_FILE_MAX_MB", { ...DIRECTORY, OSO_FILE_MAX_MB: value }]
    )
  ];

  test("a wrong or half-made one turns files off, and the log names it without a value", () => {
    for (const [named, env] of wrong) {
      const warn = mock.method(console, "warn", () => undefined);

      try {
        assert.equal(keepsFiles(env), false, JSON.stringify(env));
        warnOfFileStoreSetting(env);
        assert.equal(warn.mock.callCount(), 1);

        const line = String(warn.mock.calls[0].arguments[0]);
        const { event, setting } = JSON.parse(line) as { event: string; setting: string };

        assert.deepEqual([event, setting], ["setting-ignored", named]);

        for (const value of ["WRONG-VALUE", "the-key", "the-secret", "workshop-files", "/somewhere"]) {
          assert.ok(!line.includes(value), line);
        }
      } finally {
        warn.mock.restore();
      }
    }
  });
});

describe("what a file is (#910)", () => {
  const container = (...brands: string[]) => {
    const box = Buffer.from(`\0\0\0\0ftyp${brands[0]}\0\0\0\0${brands.slice(1).join("")}`, "latin1");

    box.writeUInt32BE(box.length, 0);

    return Buffer.concat([box, Buffer.alloc(40, 1)]);
  };

  test("is told from its content, whatever it is called", async () => {
    for (const format of ["jpeg", "png", "webp", "gif"] as const) {
      assert.equal(detectFileKind(await plainPicture().toFormat(format).toBuffer()), `image/${format}`);
    }

    for (const other of ["%PDF-1.7", "<svg onload=alert(1)>", "<html>", "x"]) {
      assert.equal(detectFileKind(Buffer.from(other)), "application/octet-stream");
    }
  });

  test("a HEIC picture is known by any of its marks; AVIF and a film are not one", () => {
    for (const brands of [["heic", "mif1"], ["mif1", "heic"], ["mif1", "miaf"], ["msf1", "hevc"]]) {
      assert.equal(detectFileKind(container(...brands)), "heic", brands.join());
    }

    for (const brands of [["avif", "mif1", "miaf"], ["isom", "mp42"], ["M4V "]]) {
      assert.equal(detectFileKind(container(...brands)), "application/octet-stream", brands.join());
    }
  });
});

describe("an upload on its way (#910)", () => {
  async function* pieces(count: number, size: number, taken: { count: number } = { count: 0 }) {
    for (let index = 0; index < count; index += 1) {
      taken.count += 1;
      yield Buffer.alloc(size, index + 1);
    }
  }

  const left = () => readdirSync(tmpdir()).filter((name) => name.startsWith("oso-upload-"));

  test("comes back as it was, whole and in parts, and has no name on the disk", async () => {
    const upload = await SpooledUpload.receive(pieces(5, 50_000), MB);

    try {
      assert.equal(upload.size, 250_000);
      assert.deepEqual(left(), []);

      const whole = Buffer.concat(await upload.stream().toArray());
      const sent = Buffer.concat([1, 2, 3, 4, 5].map((value) => Buffer.alloc(50_000, value)));

      assert.ok(whole.equals(sent));
      assert.ok((await upload.read(99_990, 20)).equals(sent.subarray(99_990, 100_010)));
      assert.equal((await upload.read(249_990, 100)).length, 10, "not beyond its end");

      const parts = Buffer.concat(
        await upload.stream([{ from: 10, to: 20 }, Buffer.from("new"), { from: 60_000, to: 200_000 }]).toArray()
      );

      assert.ok(parts.equals(Buffer.concat([sent.subarray(10, 20), Buffer.from("new"), sent.subarray(60_000, 200_000)])));
    } finally {
      await upload.close();
    }
  });

  test("one over the limit is refused there and then, with the limit in the error", async () => {
    const taken = { count: 0 };

    await assert.rejects(SpooledUpload.receive(pieces(1000, MB, taken), 3 * MB), (error: StoredFileError) => {
      assert.equal(error.code, "file-too-large");
      assert.deepEqual(error.details, { maxBytes: String(3 * MB) });
      assert.match(error.publicMessage, /at most 3\.0 MB/);
      return true;
    });
    assert.equal(taken.count, 4, "the rest was not read");
    assert.deepEqual(left(), []);

    const exact = await SpooledUpload.receive(pieces(3, MB), 3 * MB);

    assert.equal(exact.size, 3 * MB);
    await exact.close();
  });

  test("one that breaks off is an error and leaves nothing", async () => {
    await assert.rejects(
      SpooledUpload.receive(
        (async function* () {
          yield Buffer.alloc(10);
          throw new Error("gone");
        })(),
        MB
      ),
      /gone/
    );
    assert.deepEqual(left(), []);
  });

  test("no more than the limit run at once, in the order they came, also past a failure", async () => {
    const inTurn = takeTurns(2);
    const started: number[] = [];
    let running = 0;
    let most = 0;
    const results = await Promise.allSettled(
      Array.from({ length: 7 }, (_, index) =>
        inTurn(async () => {
          started.push(index);
          running += 1;
          most = Math.max(most, running);
          await wait(5);
          running -= 1;

          if (index === 1) throw new Error("no");

          return index;
        })
      )
    );

    assert.equal(most, 2);
    assert.deepEqual(started, [0, 1, 2, 3, 4, 5, 6]);
    assert.deepEqual(results.map(({ status }) => status === "fulfilled"), [true, false, true, true, true, true, true]);
    assert.equal(await inTurn(async () => "free"), "free");
  });
});

describe("errors of files (#910)", () => {
  test("each has its status", () => {
    assert.equal(errorStatusForCode(fileTooLarge(MB).code), 413);
    assert.equal(errorStatusForCode(new StoredFileError("files-unavailable").code), 503);
    assert.equal(errorStatusForCode(new StoredFileError("stored-file-not-found").code), 404);
    assert.ok([400, 409, 422].includes(errorStatusForCode(new StoredFileError("picture-heic-not-supported").code)));
  });

  test("a store that is away says nothing of where it is", () => {
    const cause = Object.assign(new Error("connect ECONNREFUSED 10.1.2.3:9000"), { code: "ECONNREFUSED" });

    assert.equal(new FileStoreUnavailableError("put", cause).reason, "Error ECONNREFUSED");
  });

  test("a name that leads out of the store is none", () => {
    assertKey("3f2a-11/00ff");

    for (const key of ["../00ff", "a/../b", "/etc/passwd", "a", "a/b/c", "a/b.txt", "", "a/b\n"]) {
      assert.throws(() => assertKey(key), JSON.stringify(key));
    }
  });
});
