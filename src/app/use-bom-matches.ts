"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { useDebouncedValue } from "@/app/use-debounced-value";
import { isSpecEmpty, readySpec, type BomLine } from "@/lib/bomForm";
import { previewLineItemMatchesAction } from "@/server/designs/bomActions";
import type { MatchingPart } from "@/server/designs/matching";

export type BomMatches = {
  count: number;
  /** The first of them. */
  parts: MatchingPart[];
  /** Why the parts cannot be told: a value that cannot be read. */
  error: string | null;
};

/** The parts that a line being edited would match, as they are now; undefined until they are read. */
export function useBomMatches(
  workspaceSlug: string,
  /** Whose design's parameters a formula in the quantity uses (#826). */
  revisionId: string | undefined,
  line: BomLine,
  isWanted: boolean
): BomMatches | undefined {
  const spec = readySpec(line.spec);
  // A fraction leaves only divisible parts (#418); one that is still being typed changes nothing yet.
  const typed = JSON.stringify({ ...spec, quantityPerDesignator: line.text.quantityPerDesignator.trim() });
  const asked = useDebouncedValue(typed, 400);

  const { data } = useQuery({
    queryKey: ["bom-preview", workspaceSlug, revisionId, asked],
    queryFn: async (): Promise<BomMatches> => {
      const result = await previewLineItemMatchesAction({ workspaceSlug, revisionId, ...(JSON.parse(asked) as typeof spec) });
      return result.ok ? { ...result.data, error: null } : { count: 0, parts: [], error: result.error };
    },
    enabled: isWanted && !isSpecEmpty(spec),
    placeholderData: keepPreviousData
  });
  return isWanted && !isSpecEmpty(spec) ? data : undefined;
}
