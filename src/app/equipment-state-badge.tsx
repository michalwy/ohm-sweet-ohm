import { equipmentCopy, equipmentStateNames } from "@/app/equipment-copy";
import type { EquipmentState } from "@/lib/equipment";

const badgeClassName = "inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium";
const warningClassName = "bg-[var(--color-warning-soft)] text-[var(--color-warning)]";

const stateClassNames: Record<EquipmentState, string> = {
  WORKING: "bg-[var(--color-success-soft)] text-[var(--color-success)]",
  BROKEN: "bg-[var(--color-error-soft)] text-[var(--color-error)]",
  IN_REPAIR: warningClassName,
  LENT: warningClassName,
  SOLD: "bg-[var(--color-bg-muted)] text-[var(--color-text-secondary)]",
  RETIRED: "bg-[var(--color-bg-muted)] text-[var(--color-text-secondary)]",
  RETURNED: "bg-[var(--color-bg-muted)] text-[var(--color-text-secondary)]"
};

export function EquipmentStateBadge({ state }: { state: EquipmentState }) {
  return <span className={`${badgeClassName} ${stateClassNames[state]}`}>{equipmentStateNames[state]}</span>;
}

/** Beside the last day of a warranty, while it matters. */
export function WarrantyBadge({ notice }: { notice: "ends-soon" | "ended" | null }) {
  if (notice === null) return null;
  return notice === "ends-soon" ? (
    <span className={`${badgeClassName} ${warningClassName}`}>{equipmentCopy.warrantyEndsSoon}</span>
  ) : (
    <span className="text-xs text-[var(--color-text-muted)]">{equipmentCopy.warrantyEnded}</span>
  );
}
