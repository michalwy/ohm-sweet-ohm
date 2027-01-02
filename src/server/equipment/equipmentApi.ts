import "server-only";

import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";

import type { ContentBlock } from "@modelcontextprotocol/server";

import { actorHasPermission, type WorkspaceActor } from "@/server/access-control/actor";
import { implementOperation } from "@/server/api/execute";
import { REST_API_BASE_PATH } from "@/server/api/restEndpoints";
import {
  changeEquipmentState,
  createEquipment,
  deleteEquipment,
  getEquipment,
  getEquipmentWithHistory,
  listEquipment,
  updateEquipment,
  type EquipmentRecord
} from "@/server/equipment/equipment";
import {
  addEquipmentFile,
  deleteEquipmentFile,
  getEquipmentFile,
  listEquipmentFiles,
  openEquipmentFile,
  updateEquipmentFile
} from "@/server/equipment/equipmentFiles";
import {
  addEquipmentFileOperation,
  changeEquipmentStateOperation,
  createEquipmentOperation,
  deleteEquipmentFileOperation,
  deleteEquipmentOperation,
  getEquipmentFileOperation,
  getEquipmentOperation,
  listEquipmentFilesOperation,
  listEquipmentOperation,
  updateEquipmentFileOperation,
  updateEquipmentOperation
} from "@/server/equipment/equipmentOperations";
import { FEEDBACK_MCP_ATTACHMENTS_MAX_TOTAL_BYTES } from "@/server/feedback/feedbackAttachmentPolicy";
import { decodeBase64File } from "@/server/files/fileContent";
import { StoredFileError } from "@/server/files/storedFileError";
import { normalizeBaseUrl } from "@/server/oauth/oauthValues";

/**
 * The equipment operations (#893). The purchase — what it cost and where it was bought — goes only to those
 * who may read purchase orders, as everywhere else in the workspace.
 */
export function visibleTo(actor: WorkspaceActor, equipment: EquipmentRecord): EquipmentRecord {
  return actorHasPermission(actor, "purchase-orders:read") ? equipment : { ...equipment, purchase: null };
}

/** One record with its history, and what of it came on orders (#895). */
export function detailVisibleTo(
  actor: WorkspaceActor,
  detail: Awaited<ReturnType<typeof getEquipmentWithHistory>>
): typeof detail {
  return {
    ...detail,
    equipment: visibleTo(actor, detail.equipment),
    orders: actorHasPermission(actor, "purchase-orders:read") ? detail.orders : []
  };
}

const readRecord = async (actor: WorkspaceActor, id: string) =>
  visibleTo(actor, await getEquipment({ workspaceId: actor.workspace.id, id }));

const by = (actor: WorkspaceActor) => ({ workspaceId: actor.workspace.id, userId: actor.user.id });

export const listEquipmentImplementation = implementOperation(listEquipmentOperation, async (actor, input) => {
  const page = await listEquipment({ workspaceId: actor.workspace.id, ...input });

  return { ...page, items: page.items.map((item) => visibleTo(actor, item)) };
});

export const getEquipmentImplementation = implementOperation(getEquipmentOperation, async (actor, { id }) =>
  detailVisibleTo(actor, await getEquipmentWithHistory({ workspaceId: actor.workspace.id, id }))
);

export const createEquipmentImplementation = implementOperation(createEquipmentOperation, async (actor, input) => {
  const { id } = await createEquipment({ ...by(actor), ...input });

  return readRecord(actor, id);
});

export const updateEquipmentImplementation = implementOperation(updateEquipmentOperation, async (actor, input) => {
  await updateEquipment({ ...by(actor), ...input });

  return readRecord(actor, input.id);
});

export const changeEquipmentStateImplementation = implementOperation(
  changeEquipmentStateOperation,
  async (actor, input) => {
    await changeEquipmentState({ ...by(actor), ...input });

    return readRecord(actor, input.id);
  }
);

export const deleteEquipmentImplementation = implementOperation(deleteEquipmentOperation, async (actor, { id }) => {
  await deleteEquipment({ workspaceId: actor.workspace.id, id });

  return { id };
});

// --- Files (#911) ---

const fileOf = (actor: WorkspaceActor, { id, fileId }: { id: string; fileId: string }) => ({
  workspaceId: actor.workspace.id,
  equipmentId: id,
  fileId
});

export const listEquipmentFilesImplementation = implementOperation(
  listEquipmentFilesOperation,
  (actor, { id, ...page }) => listEquipmentFiles({ ...page, workspaceId: actor.workspace.id, equipmentId: id })
);

/** Over MCP a file travels inside the call, so the lower limit of feedback files holds (ADR 0042, #644). */
export const addEquipmentFileImplementation = implementOperation(
  addEquipmentFileOperation,
  async (actor, { id, name, contentBase64 }) => {
    const bytes = decodeBase64File(contentBase64);

    if (!bytes) throw new StoredFileError("invalid-file-content");
    if (bytes.length > FEEDBACK_MCP_ATTACHMENTS_MAX_TOTAL_BYTES) throw new StoredFileError("file-over-mcp-limit");

    return addEquipmentFile({ actor, equipmentId: id, name, content: Readable.from([bytes]), announcedSize: bytes.length });
  }
);

export const getEquipmentFileImplementation = implementOperation(getEquipmentFileOperation, (actor, input) =>
  getEquipmentFile(fileOf(actor, input))
);

/**
 * What `get_equipment_file` answers with besides its result: a picture as an image, in the size made for the
 * page, and any other file as an embedded resource named by its address in the REST API. Runs only after the
 * operation succeeded; what it throws is the tool's error.
 */
export async function equipmentFileContent(
  args: Record<string, unknown>,
  actor: WorkspaceActor
): Promise<ContentBlock[]> {
  const [equipmentId, fileId] = [String(args.id), String(args.fileId)];
  const { pictureState, size } = await getEquipmentFile(fileOf(actor, { id: equipmentId, fileId }));

  if (pictureState !== null) {
    const picture = await openEquipmentFile({ actor, equipmentId, fileId, version: "page" });

    return [{ type: "image", data: await buffer(picture.content).then(toBase64), mimeType: picture.contentType }];
  }

  if (size > FEEDBACK_MCP_ATTACHMENTS_MAX_TOTAL_BYTES) throw new StoredFileError("file-over-mcp-limit");

  const file = await openEquipmentFile({ actor, equipmentId, fileId });
  const content = await buffer(file.content);
  const path = `/equipment/${encodeURIComponent(equipmentId)}/files/${encodeURIComponent(fileId)}/content`;

  return [
    {
      type: "resource",
      resource: {
        uri: `${normalizeBaseUrl(process.env.BETTER_AUTH_URL ?? "http://localhost:3000")}${REST_API_BASE_PATH}${path}`,
        // A manual or an invoice: clients know what to do with a PDF, and with nothing of an unnamed kind.
        mimeType: content.subarray(0, 5).toString("latin1") === "%PDF-" ? "application/pdf" : file.contentType,
        blob: toBase64(content)
      }
    }
  ];
}

const toBase64 = (bytes: Buffer) => bytes.toString("base64");

export const updateEquipmentFileImplementation = implementOperation(
  updateEquipmentFileOperation,
  (actor, { name, isMainPicture, ...file }) => updateEquipmentFile({ ...fileOf(actor, file), name, isMainPicture })
);

export const deleteEquipmentFileImplementation = implementOperation(
  deleteEquipmentFileOperation,
  async (actor, { id, fileId }) => {
    await deleteEquipmentFile({ actor, equipmentId: id, fileId });

    return { id: fileId };
  }
);
