const MAX_LINK_LENGTH = 2000;

/** An address of the web, or null. Any other kind could run a script or open a program when it is clicked. */
export function readWebLink(typed: string): string | null {
  const text = typed.trim();
  if (text.length > MAX_LINK_LENGTH || !URL.canParse(text)) return null;
  const { protocol, href } = new URL(text);
  return protocol === "http:" || protocol === "https:" ? href : null;
}
