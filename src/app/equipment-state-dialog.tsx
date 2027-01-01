"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";

import { dialogFieldGridClassName, DialogActions, DialogBody, DialogShell, openDialog, submitForm } from "@/app/dialog-shell";
import { describeEquipmentRefusal, equipmentCopy, equipmentStateNames } from "@/app/equipment-copy";
import { EquipmentField, EquipmentInput, equipmentSelectClassName, EquipmentTextarea } from "@/app/equipment-dialog";
import { SETTABLE_EQUIPMENT_STATES } from "@/lib/equipment";
import {
  leavesItsPlace,
  openEquipmentStateForm,
  readEquipmentState,
  type EquipmentStateForm,
  type SettableState
} from "@/lib/equipmentForm";
import { localToday } from "@/lib/orderDateField";
import { changeEquipmentStateAction } from "@/server/equipment/equipmentActions";
import type { EquipmentRecord } from "@/server/equipment/equipment";

const copy = equipmentCopy.stateForm;

const titles: Partial<Record<SettableState | "", string>> = { LENT: copy.lendTitle, WORKING: copy.takeBackTitle };

/** What became of a record: lent, taken back, broken, sold… Mount it while it is open. */
export function EquipmentStateDialog({
  equipment,
  start,
  workspaceSlug,
  onClose,
  onSaved
}: {
  equipment: EquipmentRecord;
  /** The state the button that opened it names: LENT to lend, WORKING to take back, none to choose here. */
  start: SettableState | "";
  workspaceSlug: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [form, setForm] = useState(() => openEquipmentStateForm(equipment, start, localToday()));
  const [isChecked, setIsChecked] = useState(false);

  useEffect(() => {
    openDialog(dialogRef.current);
  }, []);

  const mutation = useMutation({
    mutationFn: async (state: SettableState) => {
      const result = await changeEquipmentStateAction({
        workspaceSlug,
        id: equipment.id,
        ...readEquipmentState({ ...form, state })
      });
      if (!result.ok) throw new Error(result.error);
    },
    onSuccess: onSaved,
    // The window says itself what went wrong.
    onError: () => undefined
  });

  function change(changed: Partial<EquipmentStateForm>) {
    setForm((current) => ({ ...current, ...changed }));
    if (mutation.isError) mutation.reset();
  }

  const refusal = mutation.isError ? describeEquipmentRefusal(mutation.error.message) : undefined;
  function errorOf(field: keyof EquipmentStateForm) {
    if (isChecked && field === "state" && !form.state) return copy.chooseState;
    return refusal?.field === field ? refusal.text : undefined;
  }
  // A loan may change its borrower or its day; any other state is changed to another one.
  const states = SETTABLE_EQUIPMENT_STATES.filter((state) => state !== equipment.state || state === "LENT");

  return (
    <DialogShell
      ref={dialogRef}
      closeLabel={equipmentCopy.close}
      title={(titles[start] ?? copy.changeTitle).replace("{name}", () => equipment.name)}
      titleId="equipment-state-dialog-title"
      widthClassName="w-[min(40rem,calc(100vw-2rem))]"
      onClose={onClose}
    >
      <form
        className="flex min-h-0 flex-1 flex-col"
        noValidate
        onSubmit={submitForm(() => {
          setIsChecked(true);
          if (form.state && !mutation.isPending) mutation.mutate(form.state);
        })}
      >
        <DialogBody>
          <div className={dialogFieldGridClassName}>
            <EquipmentField error={errorOf("state")} id="equipment-new-state" label={copy.newState} wide="two">
              <select
                className={equipmentSelectClassName}
                id="equipment-new-state"
                value={form.state}
                onChange={(event) => change({ state: event.target.value as EquipmentStateForm["state"] })}
              >
                {form.state ? null : <option value="">{copy.chooseState}</option>}
                {states.map((state) => (
                  <option key={state} value={state}>
                    {equipmentStateNames[state]}
                  </option>
                ))}
              </select>
            </EquipmentField>
            <EquipmentField error={errorOf("happenedOn")} id="equipment-state-day" label={copy.day}>
              <EquipmentInput
                hasError={Boolean(errorOf("happenedOn"))}
                id="equipment-state-day"
                type="date"
                value={form.happenedOn}
                onChange={(happenedOn) => change({ happenedOn })}
              />
            </EquipmentField>
            {form.state === "LENT" ? (
              <>
                <EquipmentField error={errorOf("lentTo")} id="equipment-lent-to" label={copy.lentTo} wide="two">
                  <EquipmentInput
                    hasError={Boolean(errorOf("lentTo"))}
                    id="equipment-lent-to"
                    value={form.lentTo}
                    onChange={(lentTo) => change({ lentTo })}
                  />
                </EquipmentField>
                <EquipmentField error={errorOf("lentUntil")} id="equipment-lent-until" label={copy.lentUntil}>
                  <EquipmentInput
                    hasError={Boolean(errorOf("lentUntil"))}
                    id="equipment-lent-until"
                    type="date"
                    value={form.lentUntil}
                    onChange={(lentUntil) => change({ lentUntil })}
                  />
                </EquipmentField>
              </>
            ) : null}
            <EquipmentField id="equipment-state-note" label={copy.note} wide="all">
              <EquipmentTextarea id="equipment-state-note" value={form.note} onChange={(note) => change({ note })} />
            </EquipmentField>
          </div>
          {equipment.quantity > 1 ? (
            <p className="mt-3 text-sm text-[var(--color-text-secondary)]">
              {copy.allPieces.replace("{quantity}", String(equipment.quantity))}
            </p>
          ) : null}
          {leavesItsPlace(equipment, form.state) ? (
            <p className="mt-3 text-sm text-[var(--color-text-secondary)]">
              {copy.leavesPlace.replace("{location}", () => equipment.locationPath ?? "")}
            </p>
          ) : null}
        </DialogBody>
        <DialogActions
          actionLabel={copy.save}
          disabled={mutation.isPending}
          error={refusal && !refusal.field ? refusal.text : undefined}
          errorAlign="end"
        />
      </form>
    </DialogShell>
  );
}
