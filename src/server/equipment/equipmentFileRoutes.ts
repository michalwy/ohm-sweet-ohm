import "server-only";

import { z } from "zod";

import { FILE_UPLOAD_HEADER, FILE_VERSIONS, type FileUploadAnswer, type RecordAddress } from "@/lib/equipmentFiles";
import { toActionErrorCode } from "@/server/actionErrors";
import { errorStatusForCode } from "@/server/api/errorStatus";
import { getAuthorizedSessionActor } from "@/server/auth/currentActor";
import { addEquipmentFile, openEquipmentFile } from "@/server/equipment/equipmentFiles";
import { addEquipmentFileOperation, getEquipmentFileOperation } from "@/server/equipment/equipmentOperations";
import { ATTACHMENT_RESPONSE_HEADERS } from "@/server/feedback/feedbackAttachmentPolicy";
import { fileOfRequest, fileResponse } from "@/server/files/fileRequests";
import { StoredFileError } from "@/server/files/storedFileError";

/**
 * The files of a record for the Equipment page (#897): a file is too large for a server action, and a picture needs an
 * address. Both act for the session, in the workspace the address names, with the rights of equipment. They are under
 * `/api/` because Next.js cuts off a longer body of any address that `src/proxy.ts` sees.
 */

const ROUTE = "/api/workspaces/[workspaceSlug]/equipment/[equipmentId]/files";
const versionInput = z.enum(FILE_VERSIONS);

function refuse(error: unknown, route: string, headers: HeadersInit = {}): Response {
  const code = toActionErrorCode(error, "internal-error", { route });
  const maxBytes = error instanceof StoredFileError && error.details.maxBytes;
  const body: FileUploadAnswer = { ok: false, error: code, ...(maxBytes && { maxBytes: Number(maxBytes) }) };

  return Response.json(body, {
    status: code === "internal-error" ? 500 : code === "forbidden" ? 403 : errorStatusForCode(code),
    headers: { ...headers, "Cache-Control": "no-store" }
  });
}

/** Takes one file, which is the body of the request; its name is in the address. */
export async function receiveEquipmentFile(
  request: Request,
  { workspaceSlug, equipmentId }: RecordAddress
): Promise<Response> {
  try {
    const site = request.headers.get("sec-fetch-site");
    // The cookie alone could be another site's doing.
    if (request.headers.get(FILE_UPLOAD_HEADER) !== "1" || (site !== null && site !== "same-origin")) {
      throw new Error("forbidden");
    }

    const actor = await getAuthorizedSessionActor(workspaceSlug, addEquipmentFileOperation.permission);
    // A name that is too long is cut, as it comes from a disk and nobody typed it here.
    const name = new URL(request.url).searchParams.get("name") ?? "";
    const { id } = await addEquipmentFile({ actor, equipmentId, name, ...fileOfRequest(request) });
    const body: FileUploadAnswer = { ok: true, id };
    return Response.json(body, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return refuse(error, ROUTE);
  }
}

/**
 * Hands over a file, a picture in the version asked for. `HEAD` says whether it could be, so that the page can tell why
 * a download would fail. The address is left out of the headers in `next.config.mjs`, as every address of files.
 */
export async function sendEquipmentFile(
  request: Request,
  { workspaceSlug, equipmentId, fileId }: RecordAddress & { fileId: string }
): Promise<Response> {
  try {
    const actor = await getAuthorizedSessionActor(workspaceSlug, getEquipmentFileOperation.permission);
    const version = versionInput.safeParse(new URL(request.url).searchParams.get("version") ?? "original");
    if (!version.success) throw new Error("invalid-input");

    const answer = fileResponse(await openEquipmentFile({ actor, equipmentId, fileId, version: version.data }));
    if (request.method !== "HEAD") return answer;

    await answer.body?.cancel();
    return new Response(null, { headers: answer.headers });
  } catch (error) {
    return refuse(error, `${ROUTE}/[fileId]`, ATTACHMENT_RESPONSE_HEADERS);
  }
}
