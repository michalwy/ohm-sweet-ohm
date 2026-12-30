/**
 * Keeps the open record of a list in the address, so a reload or a copied link opens it again. `null`
 * takes it out. The page is not loaded again and the browser's history gets no new entry.
 */
export function writeSelectedRecordParam(param: string, recordId: string | null) {
  const url = new URL(window.location.href);
  if (recordId) {
    url.searchParams.set(param, recordId);
  } else {
    url.searchParams.delete(param);
  }
  window.history.replaceState(window.history.state, "", url.toString());
}
