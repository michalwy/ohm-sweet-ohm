// Isomorphic: what the New build window holds and what comes of it (#853). It has no React, so its tests need
// no page. What nobody chose yet is worked out from the options, which may come after the window has opened.

import { resolvePreselectedLocationId } from "@/lib/defaultLocation";
import { readTypedValues, type TypedParameterValues } from "@/lib/designParameterValues";
import type { BuildCreateOptions } from "@/server/builds/builds";

/** What the window is filled in with where it is opened for a design. */
export type NewBuildStart = {
  designId: string;
  /** Left out: the latest one. */
  revisionId?: string;
  targetQuantity?: number;
  /** Left out, or without a parameter: its default. */
  parameterValues?: TypedParameterValues;
};

export type NewBuildForm = {
  designId: string;
  /** Null while nobody chose one: the latest. */
  revisionId: string | null;
  targetQuantity: string;
  parameterValues: TypedParameterValues;
  /** Null while nobody chose one: the default of the output part, else of the workspace (#39). */
  outputLocationId: string | null;
};

export type NewBuildProblem = "designId" | "revisionId" | "targetQuantity" | "outputLocationId";

export const openNewBuildForm = (start: NewBuildStart | null): NewBuildForm => ({
  designId: start?.designId ?? "",
  revisionId: start?.revisionId ?? null,
  targetQuantity: String(start?.targetQuantity ?? 1),
  parameterValues: start?.parameterValues ?? {},
  outputLocationId: null
});

/** Another design has other revisions, parameters and defaults; how many to build stays. */
export const chooseDesign = (form: NewBuildForm, designId: string): NewBuildForm => ({
  ...openNewBuildForm({ designId }),
  targetQuantity: form.targetQuantity
});

export const selectableLocations = (options: BuildCreateOptions | undefined) =>
  (options?.locations ?? []).filter((location) => !location.isArchived);

/** What stands in the fields: the ids are empty where there is nothing to choose or to preselect. */
export function readNewBuildForm(form: NewBuildForm, options: BuildCreateOptions | undefined) {
  const design = options?.designs.find(({ id }) => id === form.designId) ?? null;
  const revisions = design?.revisions ?? [];
  // The newest comes first.
  const revision = revisions.find(({ id }) => id === form.revisionId) ?? revisions[0];
  const preselected = design
    ? resolvePreselectedLocationId(design.defaultLocationId, options?.workspaceDefaultLocationId, selectableLocations(options))
    : "";
  return {
    design,
    parameters: design?.parameters ?? [],
    revisionId: revision?.id ?? "",
    outputLocationId: form.outputLocationId ?? preselected
  };
}

/** What is wrong, by field, and what is sent once nothing is. A refused parameter value says so over its own field. */
export function checkNewBuildForm(form: NewBuildForm, options: BuildCreateOptions | undefined) {
  const { design, parameters, revisionId, outputLocationId } = readNewBuildForm(form, options);
  const { values: parameterValues, refused } = readTypedValues(parameters, form.parameterValues);
  const targetQuantity = Number(form.targetQuantity);

  const problems: NewBuildProblem[] = [];
  if (!design) problems.push("designId");
  else if (!revisionId) problems.push("revisionId");
  if (!Number.isInteger(targetQuantity) || targetQuantity < 1) problems.push("targetQuantity");
  if (!outputLocationId) problems.push("outputLocationId");

  return {
    problems,
    input:
      problems.length === 0 && Object.keys(refused).length === 0
        ? { designRevisionId: revisionId, targetQuantity, outputLocationId, parameterValues }
        : null
  };
}
