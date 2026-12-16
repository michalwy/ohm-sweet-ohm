import { z } from "zod";

import { normalizeBaseUrl } from "@/server/oauth/oauthValues";

/**
 * Links from API and MCP results to the record in the app (#354).
 *
 * A record schema declared with `linkedRecord` gains a `url` field, and `addRecordUrls` fills it for
 * every such record anywhere in an operation's output — a single record, a list's items, a record
 * nested in a result — so no implementation builds an address itself. Only the record types the
 * app can already open or highlight by address are linked (the same addresses `entity-links.tsx`
 * uses): parts, purchase orders, shopping lists, builds and locations.
 */
export type LinkedRecordKind = "part" | "purchase-order" | "shopping-list" | "build" | "location";

const recordPaths: Record<LinkedRecordKind, { page: string; param: string; pin: boolean }> = {
  part: { page: "parts", param: "selectedPartId", pin: true },
  "purchase-order": { page: "purchase-orders", param: "selectedOrderId", pin: true },
  "shopping-list": { page: "shopping-lists", param: "selectedListId", pin: true },
  build: { page: "builds", param: "selectedBuildId", pin: true },
  location: { page: "locations", param: "selectedLocationId", pin: false }
};

const linkedKinds = new WeakMap<object, LinkedRecordKind>();

/** An object schema for a record with an `id`, extended with its `url`. */
export function linkedRecord<TShape extends z.ZodRawShape>(
  kind: LinkedRecordKind,
  schema: z.ZodObject<TShape>
) {
  const linked = schema.extend({
    url: z
      .string()
      .describe(
        "Address of this record in the app: open it to show the record. Built from the instance's public URL."
      )
  });

  linkedKinds.set(linked, kind);

  return linked;
}

/** The app address of a record, from the instance's public URL (`BETTER_AUTH_URL`). */
export function recordUrl(kind: LinkedRecordKind, workspaceSlug: string, id: string) {
  const base = normalizeBaseUrl(process.env.BETTER_AUTH_URL ?? "http://localhost:3000");
  const { page, param, pin } = recordPaths[kind];

  const encoded = encodeURIComponent(id);

  // The locations page highlights by `selectedLocationId` alone; the others also pin the record.
  return `${base}/w/${encodeURIComponent(workspaceSlug)}/${page}?${param}=${encoded}${pin ? `&pinnedId=${encoded}` : ""}`;
}

type Def = {
  type: string;
  shape?: Record<string, z.ZodType>;
  element?: z.ZodType;
  innerType?: z.ZodType;
};

const defOf = (schema: z.ZodType) => (schema as unknown as { _zod: { def: Def } })._zod.def;

/** A copy of `data` with `url` set on every record of a linked schema. */
export function addRecordUrls(schema: z.ZodType, data: unknown, workspaceSlug: string): unknown {
  if (typeof data !== "object" || data === null) {
    return data;
  }

  const def = defOf(schema);

  if (def.type === "optional" || def.type === "nullable" || def.type === "default") {
    return def.innerType ? addRecordUrls(def.innerType, data, workspaceSlug) : data;
  }

  if (def.type === "array" && def.element && Array.isArray(data)) {
    return data.map((item) => addRecordUrls(def.element as z.ZodType, item, workspaceSlug));
  }

  if (def.type === "object" && def.shape && !Array.isArray(data)) {
    const record = data as Record<string, unknown>;
    const next: Record<string, unknown> = { ...record };

    for (const [key, field] of Object.entries(def.shape)) {
      if (key in record) {
        next[key] = addRecordUrls(field, record[key], workspaceSlug);
      }
    }

    const kind = linkedKinds.get(schema);

    if (kind && typeof record.id === "string") {
      next.url = recordUrl(kind, workspaceSlug, record.id);
    }

    return next;
  }

  return data;
}
