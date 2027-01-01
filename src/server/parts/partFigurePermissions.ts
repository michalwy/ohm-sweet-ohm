import { permissionSetGrants, type EffectivePermissions } from "@/server/access-control/effectivePermissions";
import type { PermissionKey } from "@/server/access-control/permissions";

/**
 * The figures of a part that come from other records than the part, each with what one has to be allowed to read for
 * it besides the parts (the user guide's `parts.md`, ADR 0026).
 */
export const PART_FIGURE_PERMISSIONS = {
  plannedQuantity: ["shopping-lists:read"],
  onOrderQuantity: ["purchase-orders:read"],
  inProductionQuantity: ["builds:read"],
  balanceQuantity: ["inventory:read", "purchase-orders:read", "builds:read"]
} as const satisfies Record<string, PermissionKey[]>;

export type PartFigure = keyof typeof PART_FIGURE_PERMISSIONS;

/** Those of them that the actor may not read. */
export function getUnreadablePartFigures({ permissions }: { permissions: EffectivePermissions }): PartFigure[] {
  return (Object.keys(PART_FIGURE_PERMISSIONS) as PartFigure[]).filter(
    (figure) => !PART_FIGURE_PERMISSIONS[figure].every((permission) => permissionSetGrants(permissions, permission))
  );
}

/** The part with null in place of these figures. */
export function withoutPartFigures<Part extends Record<PartFigure, string | null>>(
  part: Part,
  figures: readonly PartFigure[]
): Part {
  return { ...part, ...Object.fromEntries(figures.map((figure) => [figure, null])) };
}
