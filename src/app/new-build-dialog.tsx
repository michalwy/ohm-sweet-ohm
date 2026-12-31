"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";

import { dialogFieldGridClassName, DialogActions, DialogBody, DialogShell, LabelWithError, openDialog, submitForm } from "@/app/dialog-shell";
import { formLocationSelectButtonClassName, LocationTreeSelect } from "@/app/location-tree-select";
import { isErrorCode } from "@/app/page-renewal";
import { DetailedRefusal, describeRefusal } from "@/app/parameter-problems";
import { ParameterValueFields } from "@/app/parameter-value-fields";
import { requestFailedText } from "@/app/request-failed-copy";
import { SearchSelect } from "@/app/search-select";
import { ShortageAnalysisModal, ShortageStatus } from "@/app/shortage-panel";
import { buildTree } from "@/app/tree-picker-utils";
import { MAX_DESIGNATORS_PER_BUILD, MAX_DESIGNATORS_PER_UNIT } from "@/lib/buildSize";
import {
  checkNewBuildForm,
  chooseDesign,
  openNewBuildForm,
  readNewBuildForm,
  selectableLocations,
  type NewBuildForm,
  type NewBuildProblem,
  type NewBuildStart
} from "@/lib/newBuildForm";
import { createBuildAction, getBuildCreateOptionsAction } from "@/server/builds/buildActions";

export const newBuildCopy = {
  title: "New build",
  close: "Close",
  design: "Design",
  revision: "Revision",
  targetQuantity: "Target quantity",
  outputLocation: "Output location",
  loading: "Loading…",
  loadError: "Failed to load the designs.",
  selectRevision: "Select a revision",
  selectLocation: "Select a location",
  create: "Create build",
  problems: {
    designId: "Select a design.",
    revisionId: "Select a revision.",
    targetQuantity: "Whole number ≥ 1.",
    outputLocationId: "Select a location."
  } satisfies Record<NewBuildProblem, string>,
  designSelect: { placeholder: "Select a design", search: "Search designs", noMatches: "No matching designs" },
  locationSelect: {
    chooseLocation: "Choose a location",
    searchLocations: "Search locations",
    noMatchingLocations: "No matching locations",
    expandLocation: "Expand",
    collapseLocation: "Collapse"
  },
  // Why the server refused
  buildTooLarge: `This build is too large. One unit can have at most ${MAX_DESIGNATORS_PER_UNIT.toLocaleString("en")} designators, and all units together ${MAX_DESIGNATORS_PER_BUILD.toLocaleString("en")}. Make several smaller builds.`,
  nothingToAssemble: "This design revision has no designators, so there is nothing to assemble.",
  formulaQuantityRefused: "A formula in this BOM gives no quantity to build with. Check the formulas and the parameters.",
  concurrentChange: "Someone changed the same records at the same moment. Nothing was saved: try again.",
  permissionDenied: "You do not have permission to perform this action.",
  invalidInput: "Check the fields and try again."
};

export function describeNewBuildRefusal(error: Error): string {
  const code = error.message.replaceAll("_", "-");
  switch (code) {
    case "build-too-large": return newBuildCopy.buildTooLarge;
    case "nothing-to-assemble": return newBuildCopy.nothingToAssemble;
    case "output-location-required": return newBuildCopy.problems.outputLocationId;
    case "concurrent-change-try-again": return newBuildCopy.concurrentChange;
    case "workspace-permission-denied": return newBuildCopy.permissionDenied;
    case "database-unavailable":
    case "internal-error": return requestFailedText;
  }
  const described = describeRefusal(error);
  if (described) return described;
  if (code.startsWith("formula-")) return newBuildCopy.formulaQuantityRefused;
  return isErrorCode(code) ? newBuildCopy.invalidInput : requestFailedText;
}

// Every control of the window is as high as the location's button, so that a row is one line.
const fieldClassName =
  "mt-1 h-10 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-input)] px-3 text-sm text-[var(--color-text-primary)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)] disabled:opacity-60";

/** Creates a build, from the Builds page or from a design (#853). Mount it while it is open. */
export function NewBuildDialog({
  start,
  canWriteShoppingLists,
  workspaceSlug,
  onClose,
  onCreated,
  onToast
}: {
  /** What it is filled in with, or null for an empty one. */
  start: NewBuildStart | null;
  canWriteShoppingLists: boolean;
  workspaceSlug: string;
  onClose: () => void;
  onCreated: (buildId: string) => void;
  onToast: (message: string) => void;
}) {
  const copy = newBuildCopy;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [form, setForm] = useState(() => openNewBuildForm(start));
  // Nothing is marked as wrong before the first try to create.
  const [isChecked, setIsChecked] = useState(false);
  const [isAnalysisOpen, setIsAnalysisOpen] = useState(false);

  useEffect(() => {
    openDialog(dialogRef.current);
  }, []);

  const { data: options, isError } = useQuery({
    queryKey: ["build-options", workspaceSlug],
    queryFn: async () => {
      const result = await getBuildCreateOptionsAction({ workspaceSlug });
      if (!result.ok) throw new Error(result.error);
      return result.data;
    }
  });

  const { design, parameters, revisionId, outputLocationId } = readNewBuildForm(form, options);
  const designOptions = useMemo(
    () => (options?.designs ?? []).map(({ id, name, outputPartCatalogNumber }) => ({ id, name, detail: outputPartCatalogNumber })),
    [options]
  );
  const locations = useMemo(() => selectableLocations(options), [options]);
  const locationTree = useMemo(() => buildTree(locations), [locations]);
  const { problems, input } = checkNewBuildForm(form, options);
  const problemOf = (field: NewBuildProblem) =>
    isChecked && problems.includes(field) ? copy.problems[field] : undefined;
  const mutation = useMutation({
    mutationFn: async (build: NonNullable<typeof input>) => {
      const result = await createBuildAction({ workspaceSlug, ...build });
      if (!result.ok) throw new DetailedRefusal(result.error, result.errorDetails);
      return result.data;
    },
    onSuccess: ({ id }) => onCreated(id)
  });
  function change(changed: Partial<NewBuildForm>) {
    setForm((current) => ({ ...current, ...changed }));
    // What was refused is no longer what stands in the fields.
    if (mutation.isError) mutation.reset();
  }

  const analyzed = {
    workspaceSlug,
    revisionId: revisionId || null,
    targetQuantity: Math.max(1, Number.parseInt(form.targetQuantity, 10) || 1),
    parameters,
    parameterValues: form.parameterValues
  };

  return (
    <>
      <DialogShell ref={dialogRef} closeLabel={copy.close} title={copy.title} titleId="build-dialog-title" onClose={onClose}>
        <form
          className="flex min-h-0 flex-1 flex-col"
          noValidate
          onSubmit={submitForm(() => {
            setIsChecked(true);
            if (input && !mutation.isPending) mutation.mutate(input);
          })}
        >
          <DialogBody>
            <div className={dialogFieldGridClassName}>
              <div className="sm:col-span-2">
                <LabelWithError error={isError ? copy.loadError : problemOf("designId")} htmlFor="build-design-button">
                  {copy.design}
                </LabelWithError>
                <SearchSelect
                  buttonClassName={formLocationSelectButtonClassName}
                  copy={options || isError ? copy.designSelect : { ...copy.designSelect, placeholder: copy.loading, noMatches: copy.loading }}
                  name="build-design"
                  options={designOptions}
                  selectedId={design?.id ?? ""}
                  onSelectedIdChange={(id) => change(chooseDesign(form, id))}
                />
              </div>
              <div>
                <LabelWithError error={problemOf("revisionId")} htmlFor="build-revision">
                  {copy.revision}
                </LabelWithError>
                <select
                  className={fieldClassName}
                  disabled={!revisionId}
                  id="build-revision"
                  value={revisionId}
                  onChange={(event) => change({ revisionId: event.target.value })}
                >
                  {revisionId ? null : <option value="">{copy.selectRevision}</option>}
                  {design?.revisions.map((revision) => (
                    <option key={revision.id} value={revision.id}>
                      v{revision.revisionNumber}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <LabelWithError error={problemOf("outputLocationId")} htmlFor="build-output-location-button">
                  {copy.outputLocation}
                </LabelWithError>
                <LocationTreeSelect
                  buttonClassName={formLocationSelectButtonClassName}
                  className="mt-1 w-full"
                  clearable={false}
                  copy={copy.locationSelect}
                  emptyLabel={copy.selectLocation}
                  locationTree={locationTree}
                  locations={locations}
                  name="build-output-location"
                  selectedId={outputLocationId}
                  onSelectedIdChange={(id) => change({ outputLocationId: id })}
                />
              </div>
              <div>
                <LabelWithError error={problemOf("targetQuantity")} htmlFor="build-target">
                  {copy.targetQuantity}
                </LabelWithError>
                <input
                  className={fieldClassName}
                  id="build-target"
                  min={1}
                  step={1}
                  type="number"
                  value={form.targetQuantity}
                  onChange={(event) => change({ targetQuantity: event.target.value })}
                />
              </div>
              <ParameterValueFields
                idPrefix="build-parameter"
                parameters={parameters}
                typed={form.parameterValues}
                onChange={(parameterValues) => change({ parameterValues })}
              />
            </div>
            <div className="mt-4 border-t border-[var(--color-border)] pt-2">
              <ShortageStatus {...analyzed} onOpen={() => setIsAnalysisOpen(true)} />
            </div>
          </DialogBody>
          <DialogActions
            actionLabel={copy.create}
            disabled={mutation.isPending}
            error={mutation.isError ? describeNewBuildRefusal(mutation.error) : undefined}
            errorAlign="end"
          />
        </form>
      </DialogShell>

      <ShortageAnalysisModal
        {...analyzed}
        canWriteShoppingLists={canWriteShoppingLists}
        open={isAnalysisOpen}
        onClose={() => setIsAnalysisOpen(false)}
        onToast={onToast}
      />
    </>
  );
}
