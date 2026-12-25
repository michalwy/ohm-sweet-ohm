/**
 * The files a paste brings into the feedback form (#653): a screenshot, a picture copied from a page,
 * files copied in a file manager. Text copied from a document or a spreadsheet can carry a picture of
 * itself beside its plain and formatted text; that is a paste of text, so no file is taken from it.
 */
export function pastedFiles(clipboard: Pick<DataTransfer, "files" | "getData"> | null): File[] {
  const files = [...(clipboard?.files ?? [])];

  if (!clipboard || files.length === 0) {
    return [];
  }

  const formattedText = clipboard.getData("text/plain").trim() !== "" && clipboard.getData("text/html").trim() !== "";

  return formattedText ? [] : files;
}
