import { z } from "zod";

import { defineOperation } from "@/server/api/operations";
import { addEquipmentFileOperation, getEquipmentFileOperation } from "@/server/equipment/equipmentOperations";

/**
 * Two of the file operations as REST has them (#911): there the file is the body of the request or of the answer,
 * read as it comes, and only the installation's own limit holds. Their names and permissions are the tools'. Pure.
 */

export const addEquipmentFileFromBodyOperation = defineOperation({
  name: addEquipmentFileOperation.name,
  description: `${addEquipmentFileOperation.description} The body of the request is the file itself, as it is.`,
  permission: addEquipmentFileOperation.permission,
  input: addEquipmentFileOperation.input.omit({ contentBase64: true }),
  output: addEquipmentFileOperation.output
});

export const getEquipmentFileContentOperation = defineOperation({
  name: getEquipmentFileOperation.name,
  description:
    "The file itself. A picture can be read once it is prepared, a moment after it was added (picture-in-preparation until then).",
  permission: getEquipmentFileOperation.permission,
  input: getEquipmentFileOperation.input.extend({
    version: z
      .enum(["original", "page", "list"])
      .optional()
      .describe("Of a picture: as it was added (when omitted), or smaller, as WebP: page at most 1600 pixels, list 320.")
  }),
  // The answer is no JSON (`restFileDownload`).
  output: z.null()
});
