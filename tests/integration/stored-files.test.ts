import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, mock, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import sharp from "sharp";

import { prisma } from "./ownerPrisma";
import { createApiTestWorkspace } from "./apiFixtures";
import { S3_CREDENTIALS, startS3Server } from "./fixtures/s3Server";
import { resolveMemberActor, type WorkspaceActor } from "../../src/server/access-control/actor";
import { getPgBoss } from "../../src/server/db/pgBoss";
import { cleanUpFileStore, MANY_REMOVAL_ATTEMPTS, removeUnusedObjects, UNUSUALLY_MANY } from "../../src/server/files/fileRemoval";
import { fileOfRequest, fileResponse } from "../../src/server/files/fileRequests";
import { PICTURE_PREPARATION_JOB } from "../../src/server/files/pictureQueue";
import { preparePicture, prepareWaitingPictures } from "../../src/server/files/picturePreparation";
import {
  deleteStoredFile,
  getUsedFileBytes,
  openStoredFile,
  storeFile,
  type StoredFileVersion
} from "../../src/server/files/storedFiles";
import { getObjectPrefix } from "../../src/server/files/storedObjects";
import { registerFileQueues } from "../../src/server/jobs/worker";
import { executeWorkspaceDeletion } from "../../src/server/workspaces/deletionMutations";
import { wipeDomainData } from "../../src/server/workspaces/resetMutations";
import {
  gifWithHiddenData,
  HIDDEN,
  jpegWithHiddenData,
  plainPicture,
  pngWithHiddenData,
  webpWithHiddenData
} from "../support/pictures";

/**
 * The file store (#910, ADR 0057) with each of its two kinds: a directory, and a server that speaks as much of
 * the S3 interface as the app uses. The jobs are called as the worker calls them. No other file that runs beside
 * this one keeps files (`equipment-files.serial.ts` comes after it), so what belongs to the whole installation is this
 * file's alone.
 */

const MB = 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const SETTINGS = Object.keys(process.env).filter((name) => name.startsWith("OSO_FILE_"));

type Harness = {
  settings: Record<string, string>;
  keys(): Promise<string[]>;
  read(key: string): Promise<Buffer>;
  /** Puts an object there without the app, last changed `ageMs` ago. */
  put(key: string, ageMs: number): Promise<void>;
  drop(key: string): Promise<void>;
  setAway(isAway: boolean): Promise<void>;
  /** Keeps nothing of what comes in this very process, so that the memory in use is the app's. */
  setForgetful(isForgetful: boolean): Promise<void>;
  close(): Promise<unknown>;
};

async function directoryHarness(): Promise<Harness> {
  const parent = await mkdtemp(path.join(tmpdir(), "oso-store-test-"));
  const directory = path.join(parent, "files");

  await mkdir(directory);

  return {
    settings: { OSO_FILE_STORE: "directory", OSO_FILE_STORE_DIRECTORY: directory },
    async keys() {
      const found = await readdir(directory, { recursive: true, withFileTypes: true });

      return found.filter((entry) => entry.isFile()).map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)));
    },
    read: (key) => readFile(path.join(directory, key)),
    async put(key, ageMs) {
      const at = new Date(Date.now() - ageMs);

      await mkdir(path.dirname(path.join(directory, key)), { recursive: true });
      await writeFile(path.join(directory, key), "left behind");
      await utimes(path.join(directory, key), at, at);
    },
    drop: (key) => unlink(path.join(directory, key)),
    // As a disk that is not there.
    setAway: (isAway) => (isAway ? rename(directory, `${directory}-away`) : rename(`${directory}-away`, directory)),
    setForgetful: async () => undefined,
    close: () => rm(parent, { recursive: true, force: true })
  };
}

async function s3Harness(): Promise<Harness> {
  const server = await startS3Server("workshop-files");

  return {
    settings: {
      OSO_FILE_STORE: "s3",
      OSO_FILE_STORE_S3_ENDPOINT: server.endpoint,
      OSO_FILE_STORE_S3_BUCKET: "workshop-files",
      OSO_FILE_STORE_S3_ACCESS_KEY_ID: S3_CREDENTIALS.accessKeyId,
      OSO_FILE_STORE_S3_SECRET_ACCESS_KEY: S3_CREDENTIALS.secretAccessKey
    },
    keys: async () => [...server.objects.keys()],
    read: async (key) => server.objects.get(key)!.bytes,
    async put(key, ageMs) {
      server.objects.set(key, { bytes: Buffer.from("left behind"), modifiedAt: new Date(Date.now() - ageMs) });
      // More than one page of names.
      server.state.pageSize = 2;
    },
    async drop(key) {
      server.objects.delete(key);
    },
    async setAway(isAway) {
      server.state.isAway = isAway;
    },
    async setForgetful(isForgetful) {
      server.state.isForgetful = isForgetful;
    },
    close: () => server.close()
  };
}

function setFileSettings(settings: Record<string, string>) {
  for (const name of Object.keys(process.env)) {
    if (name.startsWith("OSO_FILE_")) delete process.env[name];
  }

  Object.assign(process.env, settings);
}

/** What the app writes to its error log meanwhile, which these tests cause on purpose. */
async function logged<T>(run: () => Promise<T>): Promise<{ result: T; lines: Record<string, unknown>[] }> {
  const error = mock.method(console, "error", () => undefined);
  const warn = mock.method(console, "warn", () => undefined);

  try {
    const result = await run();
    const lines = [...error.mock.calls, ...warn.mock.calls].map(({ arguments: [line] }) => JSON.parse(String(line)));

    return { result, lines };
  } finally {
    error.mock.restore();
    warn.mock.restore();
  }
}

const refused = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: { code?: string; message: string }) => {
    assert.equal(error.code ?? error.message, code);
    return true;
  });

async function* chunks(bytes: Buffer, size = 64 * 1024) {
  for (let offset = 0; offset < bytes.length; offset += size) {
    yield bytes.subarray(offset, offset + size);
  }
}

async function memberActor(label: string): Promise<WorkspaceActor> {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const actor = await resolveMemberActor({ userId: owner.id, workspace: { id: workspace.id } });

  assert.ok(actor);

  return actor;
}

const READ = "equipment:read" as const;
const WRITE = "equipment:write" as const;

let actor: WorkspaceActor;
let other: WorkspaceActor;

const store = (content: Buffer | AsyncIterable<Uint8Array>, name = "notes.txt", as = actor) =>
  storeFile({ actor: as, permission: WRITE, name, content: Buffer.isBuffer(content) ? chunks(content) : content });

async function read(fileId: string, version?: StoredFileVersion, as = actor) {
  const opened = await openStoredFile({ actor: as, permission: READ, fileId, version });

  return { ...opened, bytes: Buffer.concat(await opened.content.toArray()) };
}

const remove = (fileId: string) => deleteStoredFile({ actor, permission: WRITE, fileId });
const objectsOf = (fileId: string) => prisma.storedObject.findMany({ where: { fileId }, orderBy: { kind: "asc" } });

/** The records of this file's own files; others of the suite only have a file's record, and no object. */
async function forgetFiles() {
  await prisma.storedFile.deleteMany({ where: { workspace: { slug: { startsWith: "api-files-" } } } });
  await prisma.storedObject.deleteMany();
}

before(async () => {
  assert.deepEqual(SETTINGS, [], "the suite runs without a file store");
  actor = await memberActor("files-a");
  other = await memberActor("files-b");
  // Left by an earlier run on the same database.
  await forgetFiles();
});

after(async () => {
  const boss = await getPgBoss();

  await boss.stop({ graceful: false });
});

describe("without a file store (#910)", () => {
  beforeEach(() => setFileSettings({}));

  test("nothing is stored or opened, and a workspace uses no space", async () => {
    await refused(store(Buffer.from("x")), "files-not-offered");
    await refused(read("any"), "files-not-offered");
    await refused(remove("any"), "files-not-offered");
    assert.equal(await getUsedFileBytes(actor.workspace.id), 0);
    assert.equal(await removeUnusedObjects(), 0);
    assert.equal(await cleanUpFileStore(), 0);
    assert.equal(await prisma.storedObject.count(), 0);
  });

  test("a wrong setting is the same as none", async () => {
    setFileSettings({ OSO_FILE_STORE: "directory", OSO_FILE_STORE_DIRECTORY: "not/from/the/root" });
    await refused(store(Buffer.from("x")), "files-not-offered");
  });
});

for (const kind of ["directory", "s3"] as const) {
  describe(`files in a store of the kind "${kind}" (#910)`, () => {
    let harness: Harness;

    before(async () => {
      harness = await (kind === "directory" ? directoryHarness() : s3Harness());
    });

    beforeEach(() => setFileSettings(harness.settings));

    after(async () => {
      setFileSettings({});
      await harness.close();
      await forgetFiles();
    });

    test("a file comes back byte for byte, with its record, and goes when it is deleted", async () => {
      const content = randomBytes(700_001);
      const { id } = await store(content, "C:\\papers\\Instrukcja łącznika.pdf");
      const opened = await read(id);

      assert.ok(opened.bytes.equals(content));
      assert.deepEqual(
        [opened.name, opened.contentType, opened.isPicture, opened.size],
        ["Instrukcja łącznika.pdf", "application/octet-stream", false, content.length]
      );

      const record = await prisma.storedFile.findUniqueOrThrow({ where: { id } });
      const [object] = await objectsOf(id);

      assert.deepEqual(
        [record.workspaceId, record.createdByUserId, Number(record.size), record.pictureState],
        [actor.workspace.id, actor.user.id, content.length, null]
      );
      assert.deepEqual(await harness.keys(), [object.key]);
      assert.equal(object.store, kind === "directory" ? "directory" : "s3:workshop-files");
      assert.ok(object.key.startsWith(await getObjectPrefix()), "the installation's own part of the store");
      assert.ok(!/instrukcja|pdf/i.test(object.key), "the name says nothing of the file");

      await refused(read(id, "page"), "stored-file-not-found");
      await remove(id);
      await refused(read(id), "stored-file-not-found");
      await refused(remove(id), "stored-file-not-found");
      assert.equal(await removeUnusedObjects(), 1);
      assert.deepEqual(await harness.keys(), []);
      assert.equal(await prisma.storedObject.count(), 0);
    });

    test("a picture is given out only once it is prepared, in three versions without hidden data", async () => {
      const original = await jpegWithHiddenData({ orientation: 6, picture: plainPicture(2000, 1200) });
      const { id } = await store(original, "bench.jpg");

      for (const version of ["original", "page", "list"] as const) {
        await refused(read(id, version), "picture-in-preparation");
      }

      const [kept] = await objectsOf(id);

      assert.ok(!(await harness.read(kept.key)).includes(HIDDEN), "not even the store has the hidden data");
      assert.equal(await preparePicture(actor.workspace.id, id), "prepared");
      assert.equal(await preparePicture(actor.workspace.id, id), "gone", "once is enough");

      const [whole, page, list] = [await read(id), await read(id, "page"), await read(id, "list")];

      assert.deepEqual([whole.name, page.name, list.contentType], ["bench.jpg", "bench.webp", "image/webp"]);

      for (const { bytes, isPicture } of [whole, page, list]) {
        const { exif = Buffer.alloc(0), xmp } = await sharp(bytes).metadata();

        assert.ok(isPicture && !bytes.includes(HIDDEN) && exif.length <= 32 && !xmp);
      }

      const same = (bytes: Buffer) => sharp(bytes).autoOrient().raw().toBuffer();

      assert.ok((await same(original)).equals(await same(whole.bytes)), "the picture is as it was");

      const size = async (bytes: Buffer) => {
        const { width, height } = await sharp(bytes).metadata();

        return [width, height];
      };

      // Turned the way the picture is shown: higher than wide.
      assert.deepEqual([await size(page.bytes), await size(list.bytes)], [[960, 1600], [192, 320]]);
      assert.equal(await getUsedFileBytes(actor.workspace.id), whole.size, "the smaller versions are not counted");
      assert.equal((await objectsOf(id)).length, 3);
      assert.ok((await objectsOf(id)).every((object) => Number(object.size) > 0), "but their size is known");

      await remove(id);
      assert.equal(await removeUnusedObjects(), 3);
      assert.deepEqual(await harness.keys(), []);
    });

    test("every kind of picture, a small one never made larger", async () => {
      for (const [name, content] of [
        ["a.png", await pngWithHiddenData({ orientation: 3 })],
        ["a.webp", await webpWithHiddenData()],
        ["a.gif", await gifWithHiddenData()],
        ["a.jpg", await jpegWithHiddenData({ progressive: true })]
      ] as const) {
        const { id } = await store(content, name);

        assert.equal(await preparePicture(actor.workspace.id, id), "prepared", name);
        assert.ok(!(await read(id)).bytes.includes(HIDDEN), name);

        const page = await sharp((await read(id, "page")).bytes).metadata();

        assert.ok(page.width! <= 64, name);
        await remove(id);
      }

      await removeUnusedObjects();
    });

    test("the limit: one byte more is refused, and another number changes it", async () => {
      process.env.OSO_FILE_MAX_MB = "1";

      const { id } = await store(Buffer.alloc(MB, 1));

      await assert.rejects(store(Buffer.alloc(MB + 1, 1)), (error: { code: string; publicMessage: string; details: unknown }) => {
        assert.deepEqual([error.code, error.details], ["file-too-large", { maxBytes: String(MB) }]);
        assert.match(error.publicMessage, /1\.0 MB/);
        return true;
      });

      process.env.OSO_FILE_MAX_MB = "2";
      await remove((await store(Buffer.alloc(MB + 1, 1))).id);
      await remove(id);
      await removeUnusedObjects();
      assert.deepEqual(await harness.keys(), [], "a refused upload never reached the store");
    });

    test("the space used is right after an addition, a deletion, a failure and several at once", async () => {
      const used = () => getUsedFileBytes(actor.workspace.id);
      const first = await store(Buffer.alloc(1000, 1));

      assert.equal(await used(), 1000);

      const more = await Promise.all([2, 3, 4, 5, 6, 7].map((size) => store(Buffer.alloc(size * 1000, 1))));

      assert.equal(await used(), 28_000);
      await Promise.all([remove(first.id), remove(more[0].id), store(Buffer.alloc(500, 1))]);
      assert.equal(await used(), 25_500);

      await harness.setAway(true);
      const { lines } = await logged(() => refused(store(Buffer.alloc(9000, 1)), "files-unavailable"));
      await harness.setAway(false);

      assert.ok(lines.some(({ event }) => event === "file-store-unavailable"));
      assert.equal(await used(), 25_500);
      assert.equal(await getUsedFileBytes(other.workspace.id), 0);

      await wipeDomainData(actor.workspace.id);
      assert.equal(await used(), 0, "a reset takes the files as well");
      await removeUnusedObjects();
      assert.deepEqual(await harness.keys(), []);
    });

    test("a store that is away stops neither the app nor what waits for it", async () => {
      const text = await store(Buffer.from("text"));
      const picture = await store(await jpegWithHiddenData(), "a.jpg");

      await harness.setAway(true);

      const { lines } = await logged(async () => {
        await refused(read(text.id), "files-unavailable");

        for (let run = 0; run < 8; run += 1) {
          assert.equal(await preparePicture(actor.workspace.id, picture.id), "waits");
        }

        await remove(text.id);
        assert.equal(await removeUnusedObjects(), 0);
        assert.equal(await cleanUpFileStore(), 0);
      });

      await harness.setAway(false);

      const written = JSON.stringify(lines);

      for (const value of Object.values(harness.settings).filter((setting) => setting.length > 9)) {
        assert.ok(!written.includes(value), "the log does not say where the store is");
      }

      assert.equal(await preparePicture(actor.workspace.id, picture.id), "prepared", "waiting was not its fault");
      assert.equal(await removeUnusedObjects(), 1);
      await remove(picture.id);
      await removeUnusedObjects();
      assert.deepEqual(await harness.keys(), []);
    });

    test("a file whose content the store has lost is not given out as another one", async () => {
      const { id } = await store(Buffer.from("text"));

      await harness.drop((await objectsOf(id))[0].key);

      const { lines } = await logged(() => refused(read(id), "files-unavailable"));

      assert.deepEqual(lines.map(({ event }) => event), ["stored-object-missing"]);
      await remove(id);
      assert.equal(await removeUnusedObjects(), 1, "one that is not there is as good as deleted");
    });

    test("deleting a workspace takes its files, also when the store was away at that moment", async () => {
      const doomed = await memberActor("files-doomed");

      await store(Buffer.from("text"), "a.txt", doomed);
      const picture = await store(await jpegWithHiddenData(), "a.jpg", doomed);
      await preparePicture(doomed.workspace.id, picture.id);
      assert.equal((await harness.keys()).length, 4);

      await prisma.workspace.update({ where: { id: doomed.workspace.id }, data: { deletionScheduledAt: new Date() } });
      await harness.setAway(true);
      await logged(async () => {
        const log = mock.method(console, "log", () => undefined);
        await executeWorkspaceDeletion(doomed.workspace.id, "test");
        log.mock.restore();
        assert.equal(await removeUnusedObjects(), 0);
      });
      await harness.setAway(false);

      assert.equal(await prisma.workspace.count({ where: { id: doomed.workspace.id } }), 0);
      assert.equal((await harness.keys()).length, 4, "the store could not be told yet");
      assert.ok((await prisma.storedObject.findMany()).every(({ removalAttempts }) => removalAttempts === 1));
      assert.equal(await removeUnusedObjects(), 4);
      assert.deepEqual(await harness.keys(), []);
    });

    test("a process that stops between two steps leaves nothing for good", async () => {
      const doomed = await memberActor("files-stopped");

      await store(Buffer.from("one"), "a.txt", doomed);
      await store(Buffer.from("two"), "b.txt", doomed);
      // As the release before this one deletes a workspace: it knows of no files, so its rows go by themselves.
      // And then the process stops, before the worker comes round.
      await prisma.workspace.delete({ where: { id: doomed.workspace.id } });

      const left = await prisma.storedObject.findMany();

      assert.deepEqual(left.map(({ fileId }) => fileId), [null, null]);

      // Another stops after the store deleted the object and before its record went.
      await harness.drop(left[0].key);
      assert.equal(await removeUnusedObjects(), 2);
      assert.equal(await prisma.storedObject.count(), 0);

      // And one stops in the middle of an upload: the record waits a day, then both go.
      const key = `${await getObjectPrefix()}${randomBytes(16).toString("hex")}`;

      await harness.put(key, 0);
      await prisma.storedObject.create({
        data: { key, store: kind, kind: "CONTENT", size: 1, leaseEndsAt: new Date(Date.now() + DAY_MS) }
      });
      assert.equal(await removeUnusedObjects(), 0);
      assert.equal(await removeUnusedObjects(new Date(Date.now() + DAY_MS + 1000)), 1);
      assert.deepEqual(await harness.keys(), []);
    });

    test("the clean-up takes what has no record once it is older than a day, and only of this installation", async () => {
      const prefix = await getObjectPrefix();
      const { id } = await store(Buffer.from("text"));
      const [{ key: kept }] = await objectsOf(id);
      const young = `${prefix}young`;
      const foreign = "another-installation/old";

      await harness.put(`${prefix}old-one`, 2 * DAY_MS);
      await harness.put(`${prefix}old-two`, 2 * DAY_MS);
      await harness.put(`${prefix}old-three`, 2 * DAY_MS);
      await harness.put(young, DAY_MS / 2);
      await harness.put(foreign, 9 * DAY_MS);

      process.env.OSO_FILE_STORE_CLEAN_UP = "off";
      assert.equal(await cleanUpFileStore(), 0);
      process.env.OSO_FILE_STORE_CLEAN_UP = "on";
      assert.equal(await cleanUpFileStore(), 3);
      assert.deepEqual((await harness.keys()).sort(), [kept, young, foreign].sort());
      // Two days on the file itself is old as well, and stays: it has a record.
      assert.equal(await cleanUpFileStore(new Date(Date.now() + 2 * DAY_MS)), 1);
      assert.deepEqual((await harness.keys()).sort(), [kept, foreign].sort());

      await harness.drop(foreign);
      await remove(id);
      await removeUnusedObjects();
    });

    test("an upload is never whole in memory, nor are several at once", async () => {
      setFlagsFromString("--expose_gc");

      const collect = runInNewContext("gc") as () => void;
      // Twice: the first one goes on freeing after it returns, and until then what it frees still counts. On a busy
      // machine that was up to 60 MB, of 6 in use. The second one waits for it.
      const inUse = () => {
        collect();
        collect();
        return process.memoryUsage().arrayBuffers;
      };
      await harness.setForgetful(true);

      const before = inUse();
      let most = 0;
      const measured = setInterval(() => (most = Math.max(most, inUse())), 100);
      const size = 32 * MB;

      process.env.OSO_FILE_MAX_MB = "32";

      try {
        const files = await Promise.all(
          Array.from({ length: 6 }, () =>
            store(
              (async function* () {
                for (let sent = 0; sent < size; sent += MB / 4) {
                  yield Buffer.alloc(MB / 4, 7);
                }
              })(),
              "large.bin"
            )
          )
        );

        assert.ok(most > 0, "measured at least once");
        assert.ok(most - before < size, `${Math.round((most - before) / MB)} MB of ${(6 * size) / MB} were in memory`);

        if (kind === "directory") {
          const opened = await openStoredFile({ actor, permission: READ, fileId: files[0].id });
          let received = 0;

          most = 0;
          for await (const chunk of opened.content) {
            received += (chunk as Buffer).length;
          }

          assert.equal(received, size);
          assert.ok(most - before < size);
        }

        await Promise.all(files.map(({ id }) => remove(id)));
        await removeUnusedObjects();
      } finally {
        clearInterval(measured);
        await harness.setForgetful(false);
      }
    });

    test("the clean-up stops when unusually many have no record, until it is told to take them all", async () => {
      const prefix = await getObjectPrefix();

      for (let index = 0; index <= UNUSUALLY_MANY; index += 1) {
        await harness.put(`${prefix}old-${index}`, 2 * DAY_MS);
      }

      const { result, lines } = await logged(() => cleanUpFileStore());

      assert.equal(result, 0);
      assert.deepEqual(lines, [{ event: "file-clean-up-stopped", count: UNUSUALLY_MANY + 1, most: UNUSUALLY_MANY }]);
      assert.equal((await harness.keys()).length, UNUSUALLY_MANY + 1);

      process.env.OSO_FILE_STORE_CLEAN_UP = "all";
      assert.equal(await cleanUpFileStore(), UNUSUALLY_MANY + 1);
      assert.deepEqual(await harness.keys(), []);
    });
  });
}

describe("files, whatever keeps them (#910)", () => {
  let harness: Harness;

  before(async () => {
    harness = await directoryHarness();
  });

  beforeEach(() => setFileSettings(harness.settings));

  after(async () => {
    setFileSettings({});
    await harness.close();
    await forgetFiles();
  });

  test("a file of another workspace is not found, in every version and every way", async () => {
    const text = await store(Buffer.from("text"), "a.txt", other);
    const picture = await store(await jpegWithHiddenData(), "a.jpg", other);

    await preparePicture(other.workspace.id, picture.id);

    for (const fileId of [text.id, picture.id]) {
      for (const version of ["original", "page", "list"] as const) {
        await refused(read(fileId, version), "stored-file-not-found");
      }

      await refused(remove(fileId), "stored-file-not-found");
      assert.equal(await preparePicture(actor.workspace.id, fileId), "gone");
    }

    assert.equal((await read(picture.id, "list", other)).isPicture, true);
    assert.equal(await prisma.storedFile.count({ where: { workspaceId: other.workspace.id } }), 2);
  });

  test("the permission is asked for each time", async () => {
    const { id } = await store(Buffer.from("text"));
    const reader: WorkspaceActor = { ...actor, permissions: new Set([READ]) as never };
    const nobody: WorkspaceActor = { ...actor, permissions: new Set() as never };

    assert.equal((await read(id, undefined, reader)).size, 4);
    await refused(read(id, undefined, nobody), "workspace-permission-denied");
    await refused(store(Buffer.from("x"), "x", reader), "workspace-permission-denied");
    await refused(deleteStoredFile({ actor: reader, permission: WRITE, fileId: id }), "workspace-permission-denied");
    await remove(id);
  });

  test("an announced size over the limit is refused before anything is read", async () => {
    let isRead = false;

    await refused(
      storeFile({
        actor,
        permission: WRITE,
        name: "a.bin",
        announcedSize: 26 * MB,
        content: (async function* () {
          isRead = true;
          yield Buffer.alloc(1);
        })()
      }),
      "file-too-large"
    );
    assert.equal(isRead, false);
  });

  test("nothing, a HEIC picture, a damaged one and one of too many pixels are not taken", async () => {
    const jpeg = await jpegWithHiddenData();
    const large = await plainPicture().png().toBuffer();

    large.writeUInt32BE(100_000, 16);
    large.writeUInt32BE(100_000, 20);

    await refused(store(Buffer.alloc(0)), "file-empty");
    await refused(store(Buffer.from("\0\0\0\x18ftypheic\0\0\0\0mif1heic", "latin1")), "picture-heic-not-supported");
    await refused(store(jpeg.subarray(0, 400)), "picture-unreadable");
    await refused(store(large), "picture-too-many-pixels");
    assert.equal(await prisma.storedObject.count({ where: { file: null, leaseEndsAt: { gt: new Date() } } }), 0);
  });

  test("a picture that cannot be read after all is never given out, nor tried for ever", async () => {
    const png = await pngWithHiddenData();
    const data = png.indexOf("IDAT");

    // Its parts are in order, what is in them is not.
    png.fill(0xaa, data + 4, data + 60);

    const { id } = await store(png, "broken.png");
    const { result, lines } = await logged(() => preparePicture(actor.workspace.id, id));

    assert.equal(result, "failed");
    assert.deepEqual(lines.map(({ event }) => event), ["picture-not-prepared"]);

    for (const version of ["original", "page", "list"] as const) {
      await refused(read(id, version), "picture-unreadable");
    }

    await remove(id);

    // One whose worker stopped each time before it could say anything.
    const fatal = await store(await jpegWithHiddenData(), "fatal.jpg");
    await prisma.storedFile.update({ where: { id: fatal.id }, data: { pictureAttempts: 5 } });
    assert.equal((await logged(() => preparePicture(actor.workspace.id, fatal.id))).result, "failed");
    await remove(fatal.id);
    await removeUnusedObjects();
  });

  test("a picture deleted while it is prepared leaves nothing in the store", async () => {
    const { id } = await store(await jpegWithHiddenData({ picture: plainPicture(3000, 2000) }), "a.jpg");
    const [outcome] = await Promise.all([preparePicture(actor.workspace.id, id), wait(20).then(() => remove(id))]);

    assert.ok(["prepared", "gone"].includes(outcome));
    await removeUnusedObjects();
    assert.equal(await prisma.storedObject.count({ where: { fileId: null } }), 0);
  });

  test("the worker prepares a picture it was told of, and finds one it was not", async () => {
    const boss = await getPgBoss();
    const state = async (id: string) => (await prisma.storedFile.findUniqueOrThrow({ where: { id } })).pictureState;

    try {
      // Those of the pictures before.
      await boss.deleteAllJobs(PICTURE_PREPARATION_JOB);
      await registerFileQueues(boss);
      assert.ok((await boss.getSchedules()).some(({ name }) => name === PICTURE_PREPARATION_JOB));

      const { id } = await store(await jpegWithHiddenData(), "a.jpg");

      for (let tries = 0; (await state(id)) !== "READY"; tries += 1) {
        assert.ok(tries < 200, "prepared within ten seconds");
        await wait(50);
      }

      const lost = await prisma.storedFile.update({
        where: { id: (await store(await jpegWithHiddenData(), "lost.jpg")).id },
        data: { createdAt: new Date(Date.now() - 10 * 60 * 1000) }
      });

      await prepareWaitingPictures();

      for (let tries = 0; (await state(lost.id)) !== "READY"; tries += 1) {
        assert.ok(tries < 200);
        await wait(50);
      }
    } finally {
      for (const queue of ["picture-preparation", "file-removal", "file-clean-up"]) {
        await boss.offWork(queue);
      }

      setFileSettings({});
      await registerFileQueues(boss);
    }

    assert.ok(!(await boss.getSchedules()).some(({ name }) => name === PICTURE_PREPARATION_JOB), "off again, and nothing comes round");
  });

  test("a deletion that keeps failing is an error in the log", async () => {
    await removeUnusedObjects();

    const { id } = await store(Buffer.from("text"));
    const [{ key }] = await objectsOf(id);

    await remove(id);
    await harness.setAway(true);

    const events: unknown[][] = [];

    for (let run = 1; run <= MANY_REMOVAL_ATTEMPTS + 1; run += 1) {
      const { lines } = await logged(() => removeUnusedObjects());

      events.push(lines.filter(({ event }) => event === "stored-files-not-deleted"));
    }

    await harness.setAway(false);
    assert.deepEqual(events.flatMap((found, index) => (found.length ? [index + 1] : [])), [MANY_REMOVAL_ATTEMPTS]);
    assert.deepEqual(events[MANY_REMOVAL_ATTEMPTS - 1], [
      { event: "stored-files-not-deleted", count: 1, attempts: MANY_REMOVAL_ATTEMPTS }
    ]);
    assert.ok((await harness.keys()).includes(key));
    await removeUnusedObjects();
    assert.ok(!(await harness.keys()).includes(key));
  });

  test("over HTTP: the body of a request in, the headers of ADR 0042 out", async () => {
    const send = async (content: Buffer, name: string) => {
      const request = new Request("http://localhost/file", {
        method: "POST",
        body: new Uint8Array(content),
        headers: { "content-length": String(content.length) }
      });

      return (await storeFile({ actor, permission: WRITE, name, ...fileOfRequest(request) })).id;
    };
    const answer = async (fileId: string) => fileResponse(await openStoredFile({ actor, permission: READ, fileId }));
    const page = await answer(await send(Buffer.from("<script>alert(1)</script>"), "żółw.html"));

    assert.equal(await page.text(), "<script>alert(1)</script>");
    assert.equal(page.headers.get("content-type"), "application/octet-stream");
    assert.match(page.headers.get("content-disposition")!, /^attachment; .*filename\*=UTF-8''%C5%BC/);
    assert.equal(page.headers.get("x-content-type-options"), "nosniff");
    assert.match(page.headers.get("content-security-policy")!, /sandbox/);

    const pictureId = await send(await jpegWithHiddenData(), "a.html");

    await preparePicture(actor.workspace.id, pictureId);

    const picture = await answer(pictureId);

    assert.equal(picture.headers.get("content-type"), "image/jpeg");
    assert.match(picture.headers.get("content-disposition")!, /^inline/);
    assert.equal(Number(picture.headers.get("content-length")), (await picture.arrayBuffer()).byteLength);
    assert.deepEqual(fileOfRequest(new Request("http://localhost", { headers: { "content-length": "-5" } })).announcedSize, null);
  });
});
