import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createElement } from "react";
import { QueryClient } from "@tanstack/react-query";

import { loaded, renderDetailTab, withoutListControls } from "./renderDetailTab";

import { describeEquipmentDeletion, describeFileRefusal } from "@/app/equipment-copy";
import { getEquipmentDetailTabs } from "@/app/equipment-detail-tabs";
import { EquipmentFiles, equipmentFilesKey, StoredFiles, UploadList } from "@/app/equipment-files";
import { equipmentFilesUrl, equipmentFileUrl } from "@/lib/equipmentFiles";
import {
  chosenFiles,
  droppedFiles,
  nextLookAtPictures,
  readUploadAnswer,
  refuseBeforeSending,
  type Upload
} from "@/lib/fileUploads";
import type { EquipmentRecord } from "@/server/equipment/equipment";
import type { EquipmentFile } from "@/server/equipment/equipmentFiles";

const MB = 1024 * 1024;
const record = { workspaceSlug: "bench", equipmentId: "equipment-1" };
const invoice: EquipmentFile = {
  id: "file-1",
  name: "Invoice.pdf",
  size: 2 * MB,
  contentType: "application/octet-stream",
  pictureState: null,
  isMainPicture: false,
  addedByName: "Dana",
  createdAt: "2026-12-01T10:00:00.000Z"
};
const picture = (id: string, changed: Partial<EquipmentFile> = {}): EquipmentFile => ({
  ...invoice,
  id,
  name: `${id}.jpg`,
  contentType: "image/jpeg",
  pictureState: "READY",
  ...changed
});

describe("files before they are sent (#897)", () => {
  const file = (size: number, name = "a.pdf") => new File([new Uint8Array(size)], name);

  test("too large, empty and a folder are refused without sending; the largest allowed is not", () => {
    const refused = (size: number, isFolder = false) => refuseBeforeSending({ file: file(size), isFolder }, 1000);

    assert.equal(refused(1000), null);
    assert.deepEqual(refused(1001), { error: "file-too-large", maxBytes: 1000 });
    assert.deepEqual(refused(0), { error: "file-empty" });
    assert.deepEqual(refused(0, true), { error: "file-is-folder" });
  });

  test("what is dropped is told apart: files, folders and text", () => {
    const item = (kind: string, name: string, isDirectory = false) => ({
      kind,
      getAsFile: () => (kind === "file" ? file(1, name) : null),
      webkitGetAsEntry: () => ({ isDirectory })
    });
    const items = [item("file", "a.pdf"), item("string", "text"), item("file", "papers", true)];
    const dropped = droppedFiles({ files: [], items } as unknown as DataTransfer);

    assert.deepEqual(dropped.map(({ file: { name }, isFolder }) => [name, isFolder]), [["a.pdf", false], ["papers", true]]);
    // A browser that gives no items.
    const files = [file(1, "b.pdf")];
    assert.deepEqual(droppedFiles({ files } as unknown as DataTransfer), chosenFiles(files));
  });

  test("the answer of an upload is ours, or a fault", () => {
    assert.deepEqual(readUploadAnswer('{"ok":true,"id":"file-1"}'), { ok: true, id: "file-1" });
    const tooLarge = { ok: false, error: "file-too-large", maxBytes: 5 };
    assert.deepEqual(readUploadAnswer(JSON.stringify(tooLarge)), tooLarge);
    for (const text of ["", "<html>413</html>", "null", '{"ok":false}', "[]"]) {
      assert.deepEqual(readUploadAnswer(text), { ok: false, error: "internal-error" }, text);
    }
  });

  test("a refusal says what to do", () => {
    assert.equal(
      describeFileRefusal({ error: "file-too-large", maxBytes: 25 * MB }),
      "It is too large: one file may have at most 25.0 MB."
    );
    assert.match(describeFileRefusal({ error: "picture-heic-not-supported" }), /Save it as JPEG/);
    assert.match(describeFileRefusal({ error: "files-unavailable" }), /not available right now/);
    assert.match(describeFileRefusal({ error: "no-answer" }), /before you add it again/);
    // What is said of the record is said here too, and what nobody knows is a fault.
    assert.notEqual(describeFileRefusal({ error: "equipment-not-found" }), describeFileRefusal({ error: "odd" }));
    assert.match(describeFileRefusal({ error: "odd" }), /Try again in a moment/);
  });
});

describe("waiting for a picture (#897)", () => {
  const now = Date.parse("2027-01-02T10:00:00.000Z");
  const since = (seconds: number, pictureState: EquipmentFile["pictureState"] = "PREPARING") =>
    picture("a", { pictureState, createdAt: new Date(now - seconds * 1000).toISOString() });

  test("often while it is new, seldom later, and never without one", () => {
    assert.equal(nextLookAtPictures([since(5)], now), 2_000);
    assert.equal(nextLookAtPictures([since(3600)], now), 15_000);
    assert.equal(nextLookAtPictures([since(3600), since(5)], now), 2_000);
    assert.equal(nextLookAtPictures([since(5, "READY"), since(5, "FAILED"), since(5, null)], now), false);
    assert.equal(nextLookAtPictures([], now), false);
  });
});

describe("the files of a record (#897)", () => {
  const none = () => {};
  const render = (files: EquipmentFile[], canWrite: boolean) =>
    withoutListControls(
      renderDetailTab(
        createElement(StoredFiles, {
          canWrite,
          files,
          record,
          onDelete: none,
          onDownload: none,
          onLost: none,
          onMakeMain: none,
          onOpen: none,
          onRename: async () => null
        })
      )
    );
  const buttons = (html: string) =>
    [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(
      ([, attributes = "", content = ""]) => /aria-label="([^"]*)"/.exec(attributes)?.[1] ?? content.replace(/<[^>]*>/g, "")
    );
  const files = [picture("front", { isMainPicture: true }), picture("back"), invoice];

  test("pictures are shown small, other files listed with their size and day", () => {
    const html = render(files, true);

    assert.match(html, /<img [^>]*src="\/api\/workspaces\/bench\/equipment\/equipment-1\/files\/front\?version=list"/);
    assert.equal(html.match(/<img /g)?.length, 2);
    assert.equal(html.match(/Main picture/g)?.length, 1);
    assert.match(html, /<table.*Invoice\.pdf.*2\.0 MB.*2026/);
  });

  test("who may only read sees them all, and no button that changes one", () => {
    const html = render(files, false);

    assert.match(html, /front\.jpg.*back\.jpg.*Invoice\.pdf/);
    assert.deepEqual(buttons(html), ["Open front.jpg", "Open back.jpg", "Download: Invoice.pdf"]);
    assert.ok(buttons(render(files, true)).filter((name) => name === "More actions").length === files.length);
  });

  test("a picture that is not ready says so and is not asked for", () => {
    const html = render([picture("new", { pictureState: "PREPARING" }), picture("torn", { pictureState: "FAILED" })], false);

    assert.match(html, /In preparation.*damaged and cannot be shown/);
    assert.doesNotMatch(html, /<img /);
    assert.deepEqual(buttons(html), []);
  });

  test("each upload says how far it is, or why it was refused", () => {
    const upload = (id: number, state: Upload["state"], more: Partial<Upload> = {}): Upload => ({
      id,
      recordId: "equipment-1",
      name: `${id}.pdf`,
      state,
      sent: 0,
      ...more
    });
    const html = renderDetailTab(
      createElement(UploadList, {
        uploads: [
          upload(1, "storing", { sent: 1 }),
          upload(2, "sending", { sent: 0.4 }),
          upload(3, "waiting"),
          upload(4, "refused", { reason: "It is empty." })
        ],
        onDismiss: none
      })
    );

    assert.match(html, /1\.pdf.*Storing….*2\.pdf.*aria-valuenow="40".*40%.*3\.pdf.*Waiting.*4\.pdf.*role="alert"[^>]*>It is empty\./);
    assert.deepEqual(buttons(html), ["Dismiss 4.pdf"]);
  });

  test("only who may write is told how to add one, and how large it may be", () => {
    const tab = (canWrite: boolean, items?: EquipmentFile[]) => {
      const client = new QueryClient();
      if (items) client.setQueryData(equipmentFilesKey(record), { pages: [{ items, nextCursor: null }], pageParams: [null] });
      return renderDetailTab(
        createElement(EquipmentFiles, {
          canWrite,
          maxBytes: 7 * MB,
          record,
          uploads: [],
          onAdd: none,
          onDismiss: none,
          onNotice: none
        }),
        client
      );
    };

    assert.match(tab(true, []), /at most 7\.0 MB.*<span data-reload-safe="true"><input[^>]*type="file".*Add files.*No pictures or files yet/);
    assert.doesNotMatch(tab(false, []), /<input|<button|7\.0 MB/);
    assert.match(tab(false, []), /No pictures or files yet/);
    assert.match(tab(false), /Loading files/);
  });

  test("the tab is there where the installation keeps files, and counts them", () => {
    const ids = (content?: string) =>
      getEquipmentDetailTabs({
        canReadPurchases: false,
        detail: loaded(undefined) as never,
        equipment: { state: "WORKING", quantity: 1, fileCount: 3 } as EquipmentRecord,
        files: content,
        primaryCurrency: "PLN",
        today: "2027-01-02"
      }).map(({ id, count }) => [id, count]);

    assert.deepEqual(ids("the files"), [["details", undefined], ["files", 3], ["history", undefined]]);
    assert.deepEqual(ids(), [["details", undefined], ["history", undefined]]);
  });

  test("before a record is deleted, the files that go with it are counted", () => {
    assert.doesNotMatch(describeEquipmentDeletion(0), /file/);
    assert.match(describeEquipmentDeletion(1), /^Its file is deleted with it\. The record/);
    assert.match(describeEquipmentDeletion(12), /^Its 12 files are deleted with it\. The record/);
  });

  test("addresses keep what a name holds in its place", () => {
    assert.equal(equipmentFilesUrl({ workspaceSlug: "a/b", equipmentId: "c?d" }), "/api/workspaces/a%2Fb/equipment/c%3Fd/files");
    assert.equal(equipmentFileUrl(record, "f"), "/api/workspaces/bench/equipment/equipment-1/files/f");
    assert.equal(equipmentFileUrl(record, "f", "page"), "/api/workspaces/bench/equipment/equipment-1/files/f?version=page");
  });
});
