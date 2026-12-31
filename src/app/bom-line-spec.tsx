import { EmptyCell } from "@/app/list-table-cell";
import { PartLifecycleBadge, type PartLifecycleCopy } from "@/app/part-lifecycle-badge";
import type { BomSpec } from "@/lib/bomForm";
import { MATCHER_OPERATOR_SYMBOLS } from "@/lib/bomMatcherOperators";

export type BomLineSpecCopy = PartLifecycleCopy & { pinnedLabel: string; pinnedPartArchived: string };

type ShownSpec = Pick<BomSpec, "pinnedPart"> & {
  category: { name: string } | null;
  matchers: Array<Pick<BomSpec["matchers"][number], "key" | "attributeName" | "operator" | "value">>;
};

const chipClassName = "rounded bg-[var(--color-bg-muted)] px-1.5 py-0.5 text-xs";

/** What a BOM line is matched by, in short: in the BOM tab and in the dialog that edits it. */
export function BomLineSpec({ copy, spec }: { copy: BomLineSpecCopy; spec: ShownSpec }) {
  const { category, matchers, pinnedPart } = spec;
  if (pinnedPart) {
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <span className="font-mono">
          {copy.pinnedLabel}: {pinnedPart.catalogNumber}
        </span>
        <PartLifecycleBadge
          badgeLabels={copy.lifecycleBadgeLabels}
          labels={copy.lifecycleStatusLabels}
          status={pinnedPart.lifecycleStatus}
        />
        {pinnedPart.isArchived ? (
          <span className="rounded bg-[var(--color-warning-soft)] px-1.5 py-0.5 text-xs text-[var(--color-warning)]">
            {copy.pinnedPartArchived}
          </span>
        ) : null}
      </span>
    );
  }
  if (!category && matchers.length === 0) return <EmptyCell />;

  return (
    <span className="flex flex-wrap gap-1">
      {category ? <span className={chipClassName}>{category.name}</span> : null}
      {matchers.map(({ key, attributeName, operator, value }) => (
        <span key={key} className={chipClassName}>
          {attributeName} {MATCHER_OPERATOR_SYMBOLS[operator]} {value}
        </span>
      ))}
    </span>
  );
}
