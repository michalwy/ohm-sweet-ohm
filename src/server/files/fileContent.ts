import { detectImageType, FEEDBACK_DOWNLOAD_TYPE, type FeedbackImageType } from "@/server/feedback/feedbackAttachmentPolicy";

/** What a file is, told from its content alone, by the rules of feedback files (ADR 0042). Pure. */

export type PictureType = FeedbackImageType;
export type FileKind = PictureType | typeof FEEDBACK_DOWNLOAD_TYPE | "heic";

/** How much of its beginning says what a file is. */
export const FILE_HEAD_BYTES = 512;

/** The brands of HEIC; the last two say only "pictures", and AVIF carries them too. */
const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs"]);
const PICTURE_CONTAINER_BRANDS = new Set(["mif1", "msf1"]);
const AVIF_BRANDS = new Set(["avif", "avis"]);

export function detectFileKind(head: Buffer): FileKind {
  return detectImageType(head) ?? (isHeic(head) ? "heic" : FEEDBACK_DOWNLOAD_TYPE);
}

function isHeic(head: Buffer): boolean {
  if (head.length < 16 || head.toString("latin1", 4, 8) !== "ftyp") {
    return false;
  }

  const end = Math.min(head.readUInt32BE(0), head.length);
  const brands = [head.toString("latin1", 8, 12)];

  for (let offset = 16; offset + 4 <= end; offset += 4) {
    brands.push(head.toString("latin1", offset, offset + 4));
  }

  return (
    brands.some((brand) => HEIC_BRANDS.has(brand)) ||
    (brands.some((brand) => PICTURE_CONTAINER_BRANDS.has(brand)) && !brands.some((brand) => AVIF_BRANDS.has(brand)))
  );
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** A file that travels inside an MCP call as base64; null when the text is none. */
export function decodeBase64File(contentBase64: string): Buffer | null {
  const text = contentBase64.replace(/\s+/g, "");

  return BASE64.test(text) && text.length % 4 !== 1 ? Buffer.from(text, "base64") : null;
}
