"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";

import {
  dialogFieldGridClassName,
  DialogActions,
  DialogBody,
  DialogShell,
  openDialog,
  submitForm
} from "@/app/dialog-shell";
import { DetailedRefusal, describeRefusal } from "@/app/parameter-problems";
import { ParameterValueFields } from "@/app/parameter-value-fields";
import { readTypedValues } from "@/lib/designParameterValues";
import { createDesignVariantAction } from "@/server/designs/designActions";
import type { DesignParameterSummary } from "@/server/designs/designParameters";
import type { DesignVariantSummary } from "@/server/designs/designVariants";

export type DesignVariantDialogCopy = {
  title: string;
  /** What a variant is for before it is built. */
  hint: string;
  create: string;
  close: string;
};

/** The values of a variant that is made before it is ever built (#828). Mount it while it is open. */
export function DesignVariantDialog({
  copy,
  designId,
  parameters,
  workspaceSlug,
  getErrorMessage,
  onClose,
  onCreated
}: {
  copy: DesignVariantDialogCopy;
  designId: string;
  parameters: DesignParameterSummary[];
  workspaceSlug: string;
  getErrorMessage: (error: string) => string;
  onClose: () => void;
  /** Also for values that had their variant already. */
  onCreated: (variant: DesignVariantSummary) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const { values, refused } = readTypedValues(parameters, typed);

  useEffect(() => {
    openDialog(dialogRef.current);
  }, []);

  const mutation = useMutation({
    mutationFn: async (parameterValues: Record<string, string>) => {
      const result = await createDesignVariantAction({ workspaceSlug, designId, parameterValues });
      if (!result.ok) throw new DetailedRefusal(result.error, result.errorDetails);
      return result.data;
    },
    onSuccess: onCreated
  });

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={copy.close}
      description={copy.hint}
      title={copy.title}
      titleId="design-variant-dialog-title"
      onClose={onClose}
    >
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={submitForm(() => {
          // What is wrong with a value already stands over its field.
          if (Object.keys(refused).length === 0 && !mutation.isPending) mutation.mutate(values ?? {});
        })}
      >
        <DialogBody>
          <div className={dialogFieldGridClassName}>
            <ParameterValueFields idPrefix="variant" parameters={parameters} typed={typed} onChange={setTyped} />
          </div>
        </DialogBody>
        <DialogActions
          actionLabel={copy.create}
          disabled={mutation.isPending}
          error={mutation.isError ? (describeRefusal(mutation.error) ?? getErrorMessage(mutation.error.message)) : undefined}
          errorAlign="end"
        />
      </form>
    </DialogShell>
  );
}
