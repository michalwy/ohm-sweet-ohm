// First, before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import sharp from "sharp";

import { HEAD as headPageRoute, GET as openPageRoute } from "../../src/app/api/workspaces/[workspaceSlug]/equipment/[equipmentId]/files/[fileId]/route";
import { POST as sendPageRoute } from "../../src/app/api/workspaces/[workspaceSlug]/equipment/[equipmentId]/files/route";
import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { DELETE as deleteRecordRoute, GET as getRecordRoute } from "../../src/app/api/v1/equipment/[id]/route";
import { GET as listRoute, POST as addRoute } from "../../src/app/api/v1/equipment/[id]/files/route";
import { DELETE as deleteRoute, PATCH as updateRoute } from "../../src/app/api/v1/equipment/[id]/files/[fileId]/route";
import { GET as contentRoute } from "../../src/app/api/v1/equipment/[id]/files/[fileId]/content/route";
import { GET as listRecordsRoute } from "../../src/app/api/v1/equipment/route";
import { equipmentFilesUrl, equipmentFileUrl, FILE_UPLOAD_HEADER, type FileVersion } from "../../src/lib/equipmentFiles";
import type { PermissionKey } from "../../src/server/access-control/permissions";
import { resolveMemberActor } from "../../src/server/access-control/actor";
import { getPgBoss } from "../../src/server/db/pgBoss";
import { createEquipment, deleteEquipment } from "../../src/server/equipment/equipment";
import {
  deleteEquipmentFileAction,
  getEquipmentFilesAction,
  saveEquipmentFileAction
} from "../../src/server/equipment/equipmentActions";
import { addEquipmentFile } from "../../src/server/equipment/equipmentFiles";
import { ATTACHMENT_RESPONSE_HEADERS } from "../../src/server/feedback/feedbackAttachmentPolicy";
import { removeUnusedObjects } from "../../src/server/files/fileRemoval";
import { preparePicture } from "../../src/server/files/picturePreparation";
import { addReceivedToEquipment, undoAddReceivedToEquipment } from "../../src/server/purchase-orders/receivedToEquipment";
import { HIDDEN, jpegWithHiddenData, plainPicture } from "../support/pictures";
import { bearer, createApiTestWorkspace, createTestToken } from "./apiFixtures";
import { buy, probes, records, refuses, scope1, take, undoDelivery } from "./orderEquipmentFixtures";
import { prisma } from "./ownerPrisma";
import { runInRequest } from "./isolation/requestScope";
import { signInAsOwner } from "./signedInOwner";
import { setup as setupOrders } from "./receiptFixtures";

/**
 * The files of an equipment record over REST and MCP (#911, ADR 0056). How a file is stored is tested in
 * `stored-files.test.ts`; this file runs after it, as both look at all there is in the installation.
 */

const MB = 1024 * 1024;
const MCP_LIMIT = 6_000_000;
const PDF = Buffer.from("%PDF-1.7\nThe warranty card");

type File = {
  id: string;
  name: string;
  size: number;
  contentType: string;
  pictureState: "PREPARING" | "READY" | "FAILED" | null;
  isMainPicture: boolean;
  addedByName: string | null;
  createdAt: string;
};
type Page = { items: File[]; nextCursor: string | null; totalCount: number; filteredCount: number };
type Equipment = { id: string; fileCount: number; mainPictureId: string | null };
type Detail = { equipment: Equipment; history: unknown[]; files: File[] | null };
type Content = { type: string; data?: string; mimeType?: string; text?: string; resource?: { uri: string; mimeType: string; blob: string } };
/** An answer of either surface: what was asked for, or the code of the refusal. */
type Answer<T> = { body: T; code?: undefined } | { body?: undefined; code: string };

/** The files of a record as one surface gives them. `read` answers the bytes, and for a picture its page version. */
type Surface = {
  list(id: string, page?: Record<string, string | number>): Promise<Answer<Page>>;
  add(id: string, name: string, bytes: Buffer): Promise<Answer<File>>;
  read(id: string, fileId: string): Promise<Answer<{ bytes: Buffer; type: string }>>;
  update(id: string, fileId: string, change: Record<string, unknown>): Promise<Answer<File>>;
  remove(id: string, fileId: string): Promise<Answer<{ id: string }>>;
};

const base = "http://localhost/api/v1/equipment";

async function answerOf<T>(response: Promise<Response> | Response): Promise<Answer<T>> {
  const answer = await response;
  const body = (await answer.json()) as T & { error?: { code: string } };
  return answer.ok ? { body } : { code: `${answer.status} ${body.error?.code}` };
}

const params = <T extends object>(values: T) => ({ params: Promise.resolve(values as Record<string, string>) });

function contentOf(token: string, id: string, fileId: string, version?: string, method = "GET") {
  const url = `${base}/${id}/files/${fileId}/content${version ? `?version=${version}` : ""}`;
  return contentRoute(new Request(url, { method, headers: bearer(token) }), params({ id, fileId }));
}

function rest(token: string): Surface {
  const json = (url: string, method: string, body?: unknown) =>
    new Request(url, {
      method,
      headers: { ...bearer(token), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });

  return {
    list: (id, page = {}) =>
      answerOf(
        listRoute(
          json(`${base}/${id}/files?${new URLSearchParams(Object.entries(page).map(([key, value]) => [key, String(value)]))}`, "GET"),
          params({ id })
        )
      ),
    add: (id, name, bytes) =>
      answerOf(
        addRoute(
          new Request(`${base}/${id}/files?${new URLSearchParams({ name })}`, {
            method: "POST",
            headers: { ...bearer(token), "content-type": "application/octet-stream" },
            body: bytes as BodyInit
          }),
          params({ id })
        )
      ),
    async read(id, fileId) {
      const as = await contentOf(token, id, fileId, "page");
      // Only a picture has a version for the page.
      const answer = as.status === 404 ? await contentOf(token, id, fileId) : as;
      if (!answer.ok) return answerOf(answer);
      return { body: { bytes: Buffer.from(await answer.arrayBuffer()), type: answer.headers.get("content-type")! } };
    },
    update: (id, fileId, change) =>
      answerOf(updateRoute(json(`${base}/${id}/files/${fileId}`, "PATCH", change), params({ id, fileId }))),
    remove: (id, fileId) => answerOf(deleteRoute(json(`${base}/${id}/files/${fileId}`, "DELETE"), params({ id, fileId })))
  };
}

async function connect(token: string) {
  const client = new Client({ name: "oso-equipment-files-test", version: "1.0.0" });

  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
      requestInit: { headers: bearer(token) },
      fetch: async (url, init) => mcpPost(new Request(url, init))
    })
  );
  return client;
}

async function callTool<T>(token: string, name: string, args: Record<string, unknown>) {
  const client = await connect(token);
  const result = await client.callTool({ name, arguments: args });
  await client.close();
  const content = result.content as Content[];
  const answer: Answer<T> = result.isError
    ? { code: (JSON.parse(content[0]!.text!) as { error: { code: string } }).error.code }
    : { body: result.structuredContent as T };
  return { answer, content };
}

function mcp(token: string): Surface {
  const call = async <T>(name: string, args: Record<string, unknown>) => (await callTool<T>(token, name, args)).answer;

  return {
    list: (id, page = {}) => call("list_equipment_files", { id, ...page }),
    add: (id, name, bytes) => call("add_equipment_file", { id, name, contentBase64: bytes.toString("base64") }),
    async read(id, fileId) {
      const { answer, content } = await callTool<File>(token, "get_equipment_file", { id, fileId });
      if (!answer.body) return answer as Answer<never>;
      const [, file] = content;
      return file!.type === "image"
        ? { body: { bytes: Buffer.from(file!.data!, "base64"), type: file!.mimeType! } }
        : { body: { bytes: Buffer.from(file!.resource!.blob, "base64"), type: file!.resource!.mimeType } };
    },
    update: (id, fileId, change) => call("update_equipment_file", { id, fileId, ...change }),
    remove: (id, fileId) => call("delete_equipment_file", { id, fileId })
  };
}

const SURFACES = [
  ["REST", rest],
  ["MCP", mcp]
] as const;

async function done<T>(answer: Promise<Answer<T>>): Promise<T> {
  const { body, code } = await answer;
  assert.equal(code, undefined);
  return body as T;
}

/** Refused with the code, whatever status REST puts in front of it. */
async function refused(answer: Promise<Answer<unknown>>, code: string) {
  const { code: actual, body } = await answer;
  assert.equal(actual?.replace(/^\d+ /, ""), code, JSON.stringify(body));
}

async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(label);
  const workspaceId = workspace.id;
  const { value: token } = await createTestToken(owner.id, workspaceId, { access: "read-write" });
  const addRecord = async (name: string) => (await createEquipment({ workspaceId, userId: owner.id, name })).id;
  const tokenWith = async (permissions: PermissionKey[]) =>
    (await createTestToken(owner.id, workspaceId, { access: "custom", permissions })).value;
  const open = (id: string) =>
    done(answerOf<Detail>(getRecordRoute(new Request(`${base}/${id}`, { headers: bearer(token) }), params({ id }))));

  return { workspaceId, owner, token, addRecord, tokenWith, open, recordId: await addRecord("Bench scope") };
}

const png = () => plainPicture().png().toBuffer();

let directory: string;

const setStore = (settings: Record<string, string> | null) => {
  for (const name of Object.keys(process.env)) if (name.startsWith("OSO_FILE_")) delete process.env[name];
  if (settings) Object.assign(process.env, { OSO_FILE_STORE: "directory", OSO_FILE_STORE_DIRECTORY: directory, ...settings });
};

const stored = async () =>
  (await readdir(directory, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).length;

before(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "oso-equipment-files-"));
});

beforeEach(() => setStore({}));

after(async () => {
  setStore(null);
  // Their objects would be looked for in a store that is no more.
  await prisma.storedFile.deleteMany({ where: { objects: { some: {} } } });
  await prisma.storedObject.deleteMany();
  await rm(directory, { recursive: true, force: true });
  await (await getPgBoss()).stop({ graceful: false });
});

for (const [name, surfaceOf] of SURFACES) {
  describe(`files of an equipment record over ${name} (#911)`, () => {
    test("added, listed, read, renamed and deleted; the record says which files it has", async () => {
      const { token, recordId, owner, open, workspaceId } = await setup(`eq-files-${name.toLowerCase()}`);
      const files = surfaceOf(token);

      assert.deepEqual(await done(files.list(recordId)), { items: [], nextCursor: null, totalCount: 0, filteredCount: 0 });

      const card = await done(files.add(recordId, "C:\\papers\\Karta gwarancyjna żółta.pdf", PDF));
      const { id, createdAt, ...rest } = card;
      assert.deepEqual(rest, {
        name: "Karta gwarancyjna żółta.pdf",
        size: PDF.length,
        contentType: "application/octet-stream",
        pictureState: null,
        isMainPicture: false,
        addedByName: owner.name
      });
      assert.ok(Date.parse(createdAt));

      const photo = await done(files.add(recordId, "front.jpg", await jpegWithHiddenData()));
      assert.deepEqual([photo.contentType, photo.pictureState, photo.isMainPicture], ["image/jpeg", "PREPARING", true]);
      await refused(files.read(recordId, photo.id), "picture-in-preparation");
      await preparePicture(workspaceId, photo.id);

      assert.deepEqual(await done(files.list(recordId)), {
        items: [card, { ...photo, pictureState: "READY" }],
        nextCursor: null,
        totalCount: 2,
        filteredCount: 2
      });
      const record = await open(recordId);
      assert.deepEqual([record.equipment.fileCount, record.equipment.mainPictureId], [2, photo.id]);
      assert.deepEqual(record.files, (await done(files.list(recordId))).items);

      const readCard = await done(files.read(recordId, id));
      assert.ok(readCard.bytes.equals(PDF));
      const readPhoto = await done(files.read(recordId, photo.id));
      assert.equal(readPhoto.type, "image/webp");
      assert.equal((await sharp(readPhoto.bytes).metadata()).width, 64);
      assert.ok(!readPhoto.bytes.includes(HIDDEN));

      const renamed = await done(files.update(recordId, id, { name: " Warranty.pdf " }));
      assert.deepEqual(renamed, { ...card, name: "Warranty.pdf" });
      assert.deepEqual(await done(files.update(recordId, id, {})), renamed);
      assert.deepEqual(await done(files.remove(recordId, id)), { id });
      await refused(files.read(recordId, id), "stored-file-not-found");
      await refused(files.remove(recordId, id), "stored-file-not-found");
      assert.deepEqual((await done(files.list(recordId))).items.map((file) => file.id), [photo.id]);
      assert.equal((await open(recordId)).history.length, 1, "files leave no entry in the history");
    });

    test("the main picture is the first one added, until another is chosen", async () => {
      const { token, recordId, open, workspaceId } = await setup(`eq-main-${name.toLowerCase()}`);
      const files = surfaceOf(token);
      const main = async () => {
        const { equipment, files: listed } = await open(recordId);
        assert.deepEqual(
          listed!.filter(({ isMainPicture }) => isMainPicture).map(({ id }) => id),
          equipment.mainPictureId === null ? [] : [equipment.mainPictureId]
        );
        return equipment.mainPictureId;
      };

      const card = await done(files.add(recordId, "card.pdf", PDF));
      assert.equal(await main(), null);
      const [first, second, third] = [
        await done(files.add(recordId, "1.png", await png())),
        await done(files.add(recordId, "2.png", await png())),
        await done(files.add(recordId, "3.png", await png()))
      ];
      assert.equal(await main(), first.id);
      assert.equal((await done(files.update(recordId, second.id, { isMainPicture: true }))).isMainPicture, true);
      assert.equal(await main(), second.id);
      await refused(files.update(recordId, card.id, { isMainPicture: true }), "file-not-a-picture");
      assert.equal(await main(), second.id);

      // Without the chosen one it is the first again, and never one that cannot be shown.
      await done(files.remove(recordId, second.id));
      assert.equal(await main(), first.id);
      await prisma.storedFile.update({ where: { id: first.id, workspaceId }, data: { pictureState: "FAILED" } });
      assert.equal(await main(), third.id);
      await refused(files.update(recordId, first.id, { isMainPicture: true }), "picture-unreadable");
      await refused(files.read(recordId, first.id), "picture-unreadable");
      await done(files.remove(recordId, third.id));
      assert.equal(await main(), null);
    });

    test("a list comes in pages, in the order of adding or the other way round", async () => {
      const { token, recordId } = await setup(`eq-pages-${name.toLowerCase()}`);
      const files = surfaceOf(token);
      for (const file of ["a", "b", "c", "d", "e"]) await done(files.add(recordId, `${file}.txt`, Buffer.from(file)));

      for (const [sortDir, expected] of [["asc", ["ab", "cd", "e"]], ["desc", ["ed", "cb", "a"]]] as const) {
        const pages: string[] = [];
        let cursor: string | null = null;
        do {
          const page: Page = await done(files.list(recordId, { pageSize: 2, sortDir, ...(cursor && { cursor }) }));
          pages.push(page.items.map((file) => file.name[0]).join(""));
          assert.equal(page.totalCount, 5);
          cursor = page.nextCursor;
        } while (cursor);
        assert.deepEqual(pages, expected);
      }
    });

    test("files follow the rights of equipment", async () => {
      const { token, recordId, tokenWith } = await setup(`eq-rights-${name.toLowerCase()}`);
      const { id } = await done(surfaceOf(token).add(recordId, "card.pdf", PDF));
      const reader = surfaceOf(await tokenWith(["equipment:read"]));
      const nobody = surfaceOf(await tokenWith(["locations:read"]));

      assert.equal((await done(reader.list(recordId))).items.length, 1);
      assert.ok((await done(reader.read(recordId, id))).bytes.equals(PDF));
      for (const [as, mayRead] of [[reader, true], [nobody, false]] as const) {
        await refused(as.add(recordId, "x.txt", PDF), "permission-denied");
        await refused(as.update(recordId, id, { name: "x" }), "permission-denied");
        await refused(as.remove(recordId, id), "permission-denied");
        if (!mayRead) {
          await refused(as.list(recordId), "permission-denied");
          await refused(as.read(recordId, id), "permission-denied");
        }
      }
    });

    test("a record of another workspace, and a file of another record, are not found", async () => {
      const mine = await setup(`eq-mine-${name.toLowerCase()}`);
      const theirs = await setup(`eq-theirs-${name.toLowerCase()}`);
      const files = surfaceOf(mine.token);
      const otherId = await mine.addRecord("Another scope");
      const ofOther = await done(files.add(otherId, "card.pdf", PDF));
      const ofTheirs = await done(surfaceOf(theirs.token).add(theirs.recordId, "card.pdf", PDF));

      for (const id of [theirs.recordId, "no-such-record"]) {
        await refused(files.list(id), "equipment-not-found");
        await refused(files.add(id, "x.txt", PDF), "equipment-not-found");
        await refused(files.read(id, ofTheirs.id), "equipment-not-found");
        await refused(files.update(id, ofTheirs.id, { name: "x" }), "equipment-not-found");
        await refused(files.remove(id, ofTheirs.id), "equipment-not-found");
      }
      for (const fileId of [ofTheirs.id, ofOther.id, "no-such-file"]) {
        await refused(files.read(mine.recordId, fileId), "stored-file-not-found");
        await refused(files.update(mine.recordId, fileId, { name: "x" }), "stored-file-not-found");
        await refused(files.remove(mine.recordId, fileId), "stored-file-not-found");
      }
      assert.equal(await prisma.storedFile.count({ where: { id: { in: [ofOther.id, ofTheirs.id] }, name: "card.pdf" } }), 2);
    });

    test("what cannot be stored is refused and leaves nothing", async () => {
      const { token, recordId } = await setup(`eq-refused-${name.toLowerCase()}`);
      const files = surfaceOf(token);
      const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(64)]);
      const before = await stored();

      await refused(files.add(recordId, "empty.txt", Buffer.alloc(0)), "file-empty");
      await refused(files.add(recordId, "photo.heic", heic), "picture-heic-not-supported");
      await refused(files.add(recordId, "", PDF), "invalid-input");
      await refused(files.add(recordId, "x".repeat(201), PDF), "invalid-input");
      assert.equal((await done(files.list(recordId))).totalCount, 0);
      assert.equal(await stored(), before);

      const { id } = await done(files.add(recordId, "card.pdf", PDF));
      await refused(files.update(recordId, id, { name: " \u0000 " }), "file-name-required");
      await refused(files.update(recordId, id, { isMainPicture: false }), "invalid-input");
      assert.equal((await done(files.list(recordId))).items[0]!.name, "card.pdf");
    });
  });
}

describe("the file itself over REST (#911)", () => {
  test("a picture in each version, anything else to be downloaded, with the headers that keep it from running", async () => {
    const { token, recordId, workspaceId } = await setup("eq-content");
    const files = rest(token);
    const photo = await done(files.add(recordId, "front.jpg", await jpegWithHiddenData({ picture: plainPicture(2000, 1000) })));
    const page = await done(files.add(recordId, "page.html", Buffer.from("<script>alert(1)</script>")));
    await preparePicture(workspaceId, photo.id);

    for (const [version, type, width] of [[undefined, "image/jpeg", 2000], ["original", "image/jpeg", 2000], ["page", "image/webp", 1600], ["list", "image/webp", 320]] as const) {
      const response = await contentOf(token, recordId, photo.id, version);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(response.headers.get("content-type"), type);
      assert.equal(response.headers.get("content-length"), String(bytes.length));
      assert.match(response.headers.get("content-disposition")!, /^inline/);
      assert.equal((await sharp(bytes).metadata()).width, width);
      assert.ok(!bytes.includes(HIDDEN));
    }

    const response = await contentOf(token, recordId, page.id);
    assert.equal(response.headers.get("content-type"), "application/octet-stream");
    assert.match(response.headers.get("content-disposition")!, /^attachment; .*page\.html/);
    assert.equal(await response.text(), "<script>alert(1)</script>");

    const head = await contentOf(token, recordId, page.id, undefined, "HEAD");
    assert.deepEqual([head.status, head.body, head.headers.get("content-length")], [200, null, String(page.size)]);

    const refusals = [
      [await contentOf(token, recordId, page.id, "list"), "404 stored-file-not-found"],
      [await contentOf(token, recordId, page.id, "huge"), "400 invalid-input"],
      [await contentOf("oso_wrong", recordId, page.id), "401 unauthorized"]
    ] as const;
    for (const [answer, code] of refusals) {
      assert.equal(answer.headers.get("cache-control"), "no-store");
      for (const name of ["Content-Security-Policy", "X-Content-Type-Options"] as const) {
        assert.equal(answer.headers.get(name), ATTACHMENT_RESPONSE_HEADERS[name]);
      }
      assert.equal((await answerOf(answer)).code, code);
    }
  });

  test("a file may be as large as the installation takes, and the refusal names that", async () => {
    const { token, recordId } = await setup("eq-large");
    setStore({ OSO_FILE_MAX_MB: "7" });
    const large = Buffer.alloc(7 * MB, 1);
    const { id, size } = await done(rest(token).add(recordId, "large.bin", large));
    assert.equal(size, large.length);

    const response = await addRoute(
      new Request(`${base}/${recordId}/files?name=larger.bin`, {
        method: "POST",
        headers: bearer(token),
        body: Buffer.alloc(7 * MB + 1) as BodyInit
      }),
      params({ id: recordId })
    );
    const { error } = (await response.json()) as { error: { code: string; details: Record<string, string> } };
    assert.deepEqual([response.status, error.code, error.details], [413, "file-too-large", { maxBytes: String(7 * MB) }]);

    // What is too large for a call is read over REST.
    await refused(mcp(token).read(recordId, id), "file-over-mcp-limit");
    assert.equal((await done(rest(token).read(recordId, id))).bytes.length, large.length);
  });
});

describe("a file inside an MCP call (#911)", () => {
  test("up to 6,000,000 bytes, as base64 that is one", async () => {
    const { token, recordId } = await setup("eq-call");
    const files = mcp(token);

    const { id } = await done(files.add(recordId, "most.bin", Buffer.alloc(MCP_LIMIT, 7)));
    assert.equal((await done(files.read(recordId, id))).bytes.length, MCP_LIMIT);
    await refused(files.add(recordId, "more.bin", Buffer.alloc(MCP_LIMIT + 1, 7)), "file-over-mcp-limit");
    for (const contentBase64 of ["not base64!", "AAAAA", "A=AA"]) {
      const { answer } = await callTool(token, "add_equipment_file", { id: recordId, name: "x.txt", contentBase64 });
      await refused(Promise.resolve(answer), "invalid-file-content");
    }
    assert.equal((await done(files.list(recordId))).totalCount, 1);
  });

  test("a picture is an image, anything else a resource at its address in the REST API", async () => {
    const { token, recordId, workspaceId } = await setup("eq-blocks");
    const files = mcp(token);
    const card = await done(files.add(recordId, "card.pdf", PDF));
    const photo = await done(files.add(recordId, "front.png", await plainPicture(2000, 1000).png().toBuffer()));
    await preparePicture(workspaceId, photo.id);

    const asResource = await callTool<File>(token, "get_equipment_file", { id: recordId, fileId: card.id });
    assert.deepEqual(asResource.answer.body, card);
    assert.equal(asResource.content.length, 2);
    const { resource } = asResource.content[1]!;
    assert.equal(resource!.mimeType, "application/pdf");
    assert.ok(resource!.uri.endsWith(`/api/v1/equipment/${recordId}/files/${card.id}/content`));

    const asImage = await callTool<File>(token, "get_equipment_file", { id: recordId, fileId: photo.id });
    assert.deepEqual(asImage.content.map(({ type }) => type), ["text", "image"]);
    assert.equal((await sharp(Buffer.from(asImage.content[1]!.data!, "base64")).metadata()).width, 1600);
  });
});

describe("an installation without a file store (#911)", () => {
  test("offers none of it, says so when asked, and shows a record without files", async () => {
    const { token, recordId, open } = await setup("eq-no-store");
    const toolNames = async () => {
      const client = await connect(token);
      const { tools } = await client.listTools();
      await client.close();
      return tools.map(({ name }) => name).filter((name) => name.includes("equipment_file"));
    };
    const { id } = await done(rest(token).add(recordId, "front.png", await png()));
    assert.equal((await toolNames()).length, 5);

    setStore(null);
    assert.deepEqual(await toolNames(), []);
    for (const [, surfaceOf] of SURFACES) {
      const files = surfaceOf(token);
      await refused(files.list(recordId), "files-not-offered");
      await refused(files.add(recordId, "x.txt", PDF), "files-not-offered");
      await refused(files.read(recordId, id), "files-not-offered");
      await refused(files.update(recordId, id, { name: "x" }), "files-not-offered");
      await refused(files.remove(recordId, id), "files-not-offered");
    }
    const { equipment, files } = await open(recordId);
    assert.deepEqual([equipment.fileCount, equipment.mainPictureId, files], [0, null, null]);
  });
});

describe("a record with files (#911)", () => {
  const list = async (token: string) =>
    done(answerOf<{ items: Equipment[] }>(listRecordsRoute(new Request(base, { headers: bearer(token) }))));

  test("a list says of each record how many files it has and which picture is the main one", async () => {
    const { token, recordId, addRecord } = await setup("eq-listed");
    const emptyId = await addRecord("Empty");
    const files = rest(token);
    await done(files.add(recordId, "card.pdf", PDF));
    const photo = await done(files.add(recordId, "front.png", await png()));

    const said = new Map((await list(token)).items.map((item) => [item.id, [item.fileCount, item.mainPictureId]]));
    assert.deepEqual([said.get(recordId), said.get(emptyId)], [[2, photo.id], [0, null]]);
  });

  test("takes them along when it is deleted, and nothing of another", async () => {
    const { token, recordId, addRecord, workspaceId } = await setup("eq-deleted");
    const keptId = await addRecord("Kept");
    const files = rest(token);
    await removeUnusedObjects(new Date(Date.now() + 24 * 60 * 60 * 1000));
    const before = await stored();
    await done(files.add(recordId, "card.pdf", PDF));
    const { id: chosen } = await done(files.add(recordId, "front.png", await png()));
    await done(files.update(recordId, chosen, { isMainPicture: true }));
    const kept = await done(files.add(keptId, "card.pdf", PDF));
    assert.equal(await stored(), before + 3);

    await done(
      answerOf(deleteRecordRoute(new Request(`${base}/${recordId}`, { method: "DELETE", headers: bearer(token) }), params({ id: recordId })))
    );
    assert.deepEqual(
      (await prisma.storedFile.findMany({ where: { workspaceId } })).map(({ id }) => id),
      [kept.id]
    );
    // The worker takes what is left of them out of the store.
    await removeUnusedObjects(new Date(Date.now() + 24 * 60 * 60 * 1000));
    assert.equal(await stored(), before + 1);
    assert.ok((await done(files.read(keptId, kept.id))).bytes.equals(PDF));
  });

  test("a file that arrives while its record is being deleted is refused and not kept", async () => {
    const { owner, workspaceId, recordId } = await setup("eq-race");
    const actor = await resolveMemberActor({ userId: owner.id, workspace: { id: workspaceId } });
    assert.ok(actor);
    let adding: Promise<unknown> | undefined;

    await prisma.$transaction(async (tx) => {
      await tx.equipment.delete({ where: { id: recordId } });
      adding = assert.rejects(
        addEquipmentFile({ actor, equipmentId: recordId, name: "late.pdf", content: (async function* () { yield PDF; })() }),
        /^Error: equipment-not-found$/
      );
      // Long enough for the file to come to the record, where it waits for this to end.
      await wait(500);
    });
    await adding;
    assert.equal(await prisma.storedFile.count({ where: { workspaceId } }), 0);
  });
});

describe("undoing what made a record that has files (#911)", () => {
  const actorOf = async ({ workspaceId, userId }: { workspaceId: string; userId: string }) =>
    (await resolveMemberActor({ userId, workspace: { id: workspaceId } }))!;
  const content = async function* () {
    yield PDF;
  };

  test("a delivery: refused until the files of the record are deleted, and the refusal names it", async () => {
    const scope = await setupOrders("eq-files-undo");
    const actor = await actorOf(scope);
    const order = await buy(scope, [scope1, probes]);
    const receiptId = await take(scope, order, {
      Scope: { quantity: "2", equipment: { serialNumbers: ["S-1", "S-2"] } },
      Probe: { quantity: "10", equipment: { records: "ONE" } }
    });
    const record = (await records(scope)).find(({ serialNumber }) => serialNumber === "S-2")!;
    const file = await addEquipmentFile({ actor, equipmentId: record.id, name: "card.pdf", content: content() });

    await refuses(scope, "equipment-has-files", () => undoDelivery(scope, order, receiptId), {
      item: "Scope",
      equipment: "Scope (S-2)"
    });
    assert.equal(await prisma.storedFile.count({ where: { id: file.id } }), 1);

    await prisma.storedFile.delete({ where: { id: file.id } });
    await undoDelivery(scope, order, receiptId);
    assert.deepEqual(await records(scope), []);
  });

  test("a delivery that only added pieces to a record leaves it, and so its files", async () => {
    const scope = await setupOrders("eq-files-added");
    const actor = await actorOf(scope);
    const { id: equipmentId } = await createEquipment({ workspaceId: scope.workspaceId, userId: scope.userId, name: "Probe", quantity: 2 });
    await addEquipmentFile({ actor, equipmentId, name: "card.pdf", content: content() });
    const order = await buy(scope, [probes]);
    const receiptId = await take(scope, order, { Probe: { quantity: "10", equipment: { equipmentId } } }, { unplaced: ["Probe"] });

    await undoDelivery(scope, order, receiptId);
    assert.equal(await prisma.storedFile.count({ where: { equipmentId } }), 1);
    await deleteEquipment({ workspaceId: scope.workspaceId, id: equipmentId });
    assert.equal(await prisma.storedFile.count({ where: { workspaceId: scope.workspaceId } }), 0);
  });

  test("adding a received item to equipment: refused in the same way", async () => {
    const scope = await setupOrders("eq-files-take-back");
    const actor = await actorOf(scope);
    const order = await buy(scope, [{ name: "Meter", quantity: "1", price: "100" }]);
    await take(scope, order, { Meter: { quantity: "1" } });
    const item = { workspaceId: scope.workspaceId, orderId: order.orderId, itemId: order.items.Meter!, userId: scope.userId };
    await addReceivedToEquipment({ ...item, locationId: scope.a });
    const [record] = await records(scope);
    const file = await addEquipmentFile({ actor, equipmentId: record!.id, name: "card.pdf", content: content() });

    await refuses(scope, "equipment-has-files", () => undoAddReceivedToEquipment(item), { item: "Meter", equipment: "Meter" });
    await prisma.storedFile.delete({ where: { id: file.id } });
    await undoAddReceivedToEquipment(item);
    assert.deepEqual(await records(scope), []);
  });
});

describe("the files of a record on its page (#897)", () => {
  type Sent = { ok: true; id: string } | { ok: false; error: string; maxBytes?: number };
  const origin = "http://localhost";

  /** The page of a workspace for somebody with these rights, or its owner. */
  async function page(label: string, permissions?: PermissionKey[]) {
    const scope = await setup(label);
    const { slug } = await prisma.workspace.findUniqueOrThrow({ where: { id: scope.workspaceId }, select: { slug: true } });
    return { ...scope, slug, ...(await as(scope.workspaceId, slug, permissions)) };
  }

  async function as(workspaceId: string, slug: string, permissions?: PermissionKey[]) {
    const cookie = await signInAsOwner(workspaceId);
    if (permissions) {
      const member = await prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId }, orderBy: { createdAt: "desc" } });
      const role = await prisma.role.create({
        data: {
          workspaceId,
          name: `some-${Date.now()}`,
          isSystem: false,
          permissions: { create: permissions.map((permissionKey) => ({ permissionKey })) }
        }
      });
      await prisma.workspaceMemberRole.deleteMany({ where: { workspaceMemberId: member.id } });
      await prisma.workspaceMemberRole.create({ data: { workspaceMemberId: member.id, roleId: role.id } });
    }

    const send = async (equipmentId: string, name: string, bytes: Buffer, headers: Record<string, string> = { [FILE_UPLOAD_HEADER]: "1" }) => {
      const record = { workspaceSlug: slug, equipmentId };
      const url = `${origin}${equipmentFilesUrl(record)}?${new URLSearchParams({ name })}`;
      const request = new Request(url, { method: "POST", headers, body: bytes as BodyInit });
      const response = await runInRequest(cookie, () => sendPageRoute(request, params(record) as never));
      return { status: response.status, body: (await response.json()) as Sent };
    };
    const open = (equipmentId: string, fileId: string, version?: FileVersion, method: "GET" | "HEAD" = "GET") => {
      const record = { workspaceSlug: slug, equipmentId };
      const request = new Request(`${origin}${equipmentFileUrl(record, fileId, version)}`, { method });
      const route = method === "HEAD" ? headPageRoute : openPageRoute;
      return runInRequest(cookie, () => route(request, params({ ...record, fileId }) as never));
    };
    const act = <T>(action: () => Promise<T>) => runInRequest(cookie, action);
    return { send, open, act };
  }

  const sent = async (answer: Promise<{ body: Sent }>) => {
    const { body } = await answer;
    assert.ok(body.ok, JSON.stringify(body));
    return body.id;
  };
  const codeOf = async (response: Promise<Response>) => {
    const answer = await response;
    assert.equal(answer.headers.get("cache-control"), "no-store");
    return [answer.status, ((await answer.json()) as { error: string }).error];
  };

  test("added, listed, opened in each version, renamed, made the main one and deleted", async () => {
    const { recordId, slug, workspaceId, send, open, act } = await page("eq-page");
    const card = await sent(send(recordId, `${"x".repeat(250)}.pdf`, PDF));
    const first = await sent(send(recordId, "front.jpg", await jpegWithHiddenData({ picture: plainPicture(2000, 1000) })));
    const second = await sent(send(recordId, "back.png", await png()));
    const list = async () => {
      const result = await act(() => getEquipmentFilesAction({ workspaceSlug: slug, id: recordId }));
      assert.ok(result.ok);
      return result.data.items;
    };

    const listed = await list();
    assert.deepEqual(listed.map(({ id, pictureState, isMainPicture }) => [id, pictureState, isMainPicture]), [
      [card, null, false],
      [first, "PREPARING", true],
      [second, "PREPARING", false]
    ]);
    assert.equal(listed[0]!.name.length, 200, "a name from a disk is cut, not refused");
    assert.ok(listed.every(({ addedByName }) => addedByName));
    assert.deepEqual(await codeOf(open(recordId, first, "list")), [409, "picture-in-preparation"]);
    await preparePicture(workspaceId, first);

    for (const [version, type, width] of [[undefined, "image/jpeg", 2000], ["page", "image/webp", 1600], ["list", "image/webp", 320]] as const) {
      const response = await open(recordId, first, version);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.deepEqual([response.status, response.headers.get("content-type")], [200, type]);
      assert.equal((await sharp(bytes).metadata()).width, width);
      assert.ok(!bytes.includes(HIDDEN));
    }
    const download = await open(recordId, card);
    assert.match(download.headers.get("content-disposition")!, /^attachment; /);
    for (const name of Object.keys(ATTACHMENT_RESPONSE_HEADERS) as Array<keyof typeof ATTACHMENT_RESPONSE_HEADERS>) {
      assert.equal(download.headers.get(name), ATTACHMENT_RESPONSE_HEADERS[name], name);
    }
    assert.ok(Buffer.from(await download.arrayBuffer()).equals(PDF));
    const head = await open(recordId, card, undefined, "HEAD");
    assert.deepEqual([head.status, head.body, head.headers.get("content-length")], [200, null, String(PDF.length)]);

    const save = (change: { name?: string; isMainPicture?: true; fileId: string }) =>
      act(() => saveEquipmentFileAction({ workspaceSlug: slug, id: recordId, ...change }));
    assert.ok((await save({ fileId: card, name: "Card.pdf" })).ok);
    assert.ok((await save({ fileId: second, isMainPicture: true })).ok);
    assert.deepEqual(await save({ fileId: card, name: " " }), { ok: false, error: "file-name-required" });
    assert.ok((await act(() => deleteEquipmentFileAction({ workspaceSlug: slug, id: recordId, fileId: first }))).ok);
    assert.deepEqual((await list()).map(({ name, isMainPicture }) => [name, isMainPicture]), [
      ["Card.pdf", false],
      ["back.png", true]
    ]);
    assert.deepEqual(await codeOf(open(recordId, first)), [404, "stored-file-not-found"]);
  });

  test("what cannot be stored is refused with its reason, a large one with the limit", async () => {
    const { recordId, send, open } = await page("eq-page-refused");
    setStore({ OSO_FILE_MAX_MB: "1" });
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(64)]);

    assert.deepEqual(await send(recordId, "large.bin", Buffer.alloc(MB + 1)), {
      status: 413,
      body: { ok: false, error: "file-too-large", maxBytes: MB }
    });
    assert.deepEqual((await send(recordId, "photo.heic", heic)).body, { ok: false, error: "picture-heic-not-supported" });
    assert.deepEqual((await send(recordId, "empty.txt", Buffer.alloc(0))).body, { ok: false, error: "file-empty" });
    assert.equal(await prisma.storedFile.count({ where: { equipmentId: recordId } }), 0);

    const card = await sent(send(recordId, "card.pdf", PDF));
    assert.deepEqual(await codeOf(open(recordId, card, "huge" as FileVersion)), [400, "invalid-input"]);
    assert.deepEqual(await codeOf(open(recordId, card, "list")), [404, "stored-file-not-found"]);
  });

  test("another site cannot send a file with somebody's cookie", async () => {
    const { recordId, send } = await page("eq-page-foreign");

    for (const headers of [
      {} as Record<string, string>,
      { [FILE_UPLOAD_HEADER]: "0" },
      { [FILE_UPLOAD_HEADER]: "1", "sec-fetch-site": "cross-site" },
      { [FILE_UPLOAD_HEADER]: "1", "sec-fetch-site": "same-site" }
    ]) {
      assert.deepEqual(await send(recordId, "card.pdf", PDF, headers), { status: 403, body: { ok: false, error: "forbidden" } });
    }
    await sent(send(recordId, "card.pdf", PDF, { [FILE_UPLOAD_HEADER]: "1", "sec-fetch-site": "same-origin" }));
    assert.equal(await prisma.storedFile.count({ where: { equipmentId: recordId } }), 1);
  });

  test("a reader opens files and changes none; without the right to equipment there are none", async () => {
    const { recordId, slug, workspaceId, send } = await page("eq-page-rights");
    const fileId = await sent(send(recordId, "card.pdf", PDF));
    const change = { workspaceSlug: slug, id: recordId, fileId };
    const denied = { ok: false, error: "workspace-permission-denied" };

    for (const [permission, mayRead] of [["equipment:read", true], ["locations:read", false]] as const) {
      const person = await as(workspaceId, slug, [permission]);
      assert.deepEqual(await person.send(recordId, "x.txt", PDF), { status: 403, body: denied });
      assert.deepEqual(await person.act(() => saveEquipmentFileAction({ ...change, name: "x" })), denied);
      assert.deepEqual(await person.act(() => deleteEquipmentFileAction(change)), denied);
      const listed = await person.act(() => getEquipmentFilesAction({ workspaceSlug: slug, id: recordId }));
      if (mayRead) {
        assert.ok(listed.ok && listed.data.items.length === 1);
        assert.ok(Buffer.from(await (await person.open(recordId, fileId)).arrayBuffer()).equals(PDF));
      } else {
        assert.deepEqual(listed, denied);
        assert.deepEqual(await codeOf(person.open(recordId, fileId)), [403, denied.error]);
        assert.equal((await person.open(recordId, fileId, undefined, "HEAD")).status, 403);
      }
    }
    assert.equal((await prisma.storedFile.findUniqueOrThrow({ where: { id: fileId } })).name, "card.pdf");
  });

  test("nobody reaches a record of another workspace or a file of another record, and nobody signed out any", async () => {
    const mine = await page("eq-page-mine");
    const theirs = await page("eq-page-theirs");
    const ofTheirs = await sent(theirs.send(theirs.recordId, "card.pdf", PDF));
    const ofOther = await sent(mine.send(await mine.addRecord("Another"), "card.pdf", PDF));

    assert.deepEqual((await mine.send(theirs.recordId, "x.txt", PDF)).body, { ok: false, error: "equipment-not-found" });
    assert.deepEqual(await codeOf(mine.open(theirs.recordId, ofTheirs)), [404, "equipment-not-found"]);
    for (const fileId of [ofTheirs, ofOther]) {
      assert.deepEqual(await codeOf(mine.open(mine.recordId, fileId)), [404, "stored-file-not-found"]);
      const own = { workspaceSlug: mine.slug, id: mine.recordId, fileId };
      const missing = { ok: false, error: "stored-file-not-found" };
      assert.deepEqual(await mine.act(() => saveEquipmentFileAction({ ...own, name: "x" })), missing);
      assert.deepEqual(await mine.act(() => deleteEquipmentFileAction(own)), missing);
    }

    // The address names their workspace, the cookie is mine; then none at all.
    const address = { workspaceSlug: theirs.slug, equipmentId: theirs.recordId };
    const openTheirs = () => openPageRoute(new Request(`${origin}/x`), params({ ...address, fileId: ofTheirs }) as never);
    const sendTheirs = () =>
      sendPageRoute(
        new Request(`${origin}/x?name=x.txt`, { method: "POST", headers: { [FILE_UPLOAD_HEADER]: "1" }, body: PDF as BodyInit }),
        params(address) as never
      );
    for (const attempt of [openTheirs, sendTheirs]) {
      for (const answer of [mine.act(attempt), runInRequest("", attempt)]) {
        assert.deepEqual(await codeOf(answer), [404, "workspace-not-found"]);
      }
    }
    assert.equal(await prisma.storedFile.count({ where: { equipmentId: theirs.recordId } }), 1);
  });

  test("a store that is away, and an installation without one, say so", async () => {
    const { recordId, slug, send, open, act } = await page("eq-page-away");
    const fileId = await sent(send(recordId, "card.pdf", PDF));

    setStore({ OSO_FILE_STORE_DIRECTORY: path.join(directory, "gone") });
    assert.equal((await open(recordId, fileId, undefined, "HEAD")).status, 503);
    assert.deepEqual(await codeOf(open(recordId, fileId)), [503, "files-unavailable"]);
    assert.deepEqual((await send(recordId, "x.txt", PDF)).body, { ok: false, error: "files-unavailable" });
    const listed = await act(() => getEquipmentFilesAction({ workspaceSlug: slug, id: recordId }));
    assert.ok(listed.ok && listed.data.items.length === 1, "what there is can still be listed");

    setStore(null);
    assert.deepEqual((await send(recordId, "x.txt", PDF)).body, { ok: false, error: "files-not-offered" });
    assert.deepEqual((await codeOf(open(recordId, fileId)))[1], "files-not-offered");
  });
});
