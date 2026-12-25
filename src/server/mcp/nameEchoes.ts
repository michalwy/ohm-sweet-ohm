/**
 * A schema without the descriptions that only repeat their property's name (#691): `"Build id."` on
 * `buildId` tells a client nothing the name does not. The zod schema keeps them, so the OpenAPI
 * document does too. A description with any other word in it stays, whatever it says.
 */
export function withoutNameEchoes(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(withoutNameEchoes);
  }

  if (typeof node !== "object" || node === null) {
    return node;
  }

  return Object.fromEntries(
    Object.entries(node as Record<string, unknown>).map(([key, value]) => {
      if (key !== "properties" || typeof value !== "object" || value === null) {
        return [key, withoutNameEchoes(value)];
      }

      return [
        key,
        Object.fromEntries(
          Object.entries(value as Record<string, unknown>).map(([name, property]) => [
            name,
            withoutNameEchoes(withoutNameEcho(name, property))
          ])
        )
      ];
    })
  );
}

function withoutNameEcho(name: string, property: unknown) {
  const { description, ...rest } = property as { description?: unknown };

  return typeof description === "string" && toWords(description) === toWords(name) ? rest : property;
}

/** `buildId`, `"Build id."` and `"The build's id."` alike: "build id". */
function toWords(text: string) {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/^the /, "")
    .replaceAll("'s ", " ")
    .replace(/\.$/, "");
}
