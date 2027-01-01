"use client";

import { EquipmentRecordSelect } from "@/app/equipment-record-select";
import { orderEquipmentCopy } from "@/app/order-equipment-copy";
import {
  countNewRecords,
  EQUIPMENT_RECORDS_CHOICES,
  MAX_NEW_EQUIPMENT_RECORDS,
  type EquipmentRecordsChoice,
  type ReceivedEquipmentTexts
} from "@/lib/orderEquipment";

const copy = orderEquipmentCopy.receive;
const fieldClassName =
  "min-h-8 w-full rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] px-2 py-1 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-border-hover)] focus:ring-2 focus:ring-[var(--color-ring)]";
const labelClassName = "text-xs font-medium text-[var(--color-text-secondary)]";

/** What a received equipment line becomes (#895), under its row in the receive window. */
export function ReceiveEquipmentFields({
  goesBackInto,
  item,
  pieces,
  texts,
  workspaceSlug,
  onChange
}: {
  /** The record that the pieces go back into by themselves; then there is nothing to choose. */
  goesBackInto: string | null;
  item: { id: string; equipmentId: string | null; equipmentName: string | null };
  /** How many pieces are here. */
  pieces: number;
  texts: ReceivedEquipmentTexts;
  workspaceSlug: string;
  onChange: (texts: ReceivedEquipmentTexts) => void;
}) {
  if (goesBackInto !== null) {
    return (
      <p className="text-xs text-[var(--color-text-muted)]">{copy.goesBack.replace("{name}", () => goesBackInto)}</p>
    );
  }
  const count = Math.min(countNewRecords(texts, pieces), MAX_NEW_EQUIPMENT_RECORDS);
  const id = (field: string) => `receive-${field}-${item.id}`;

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid w-60 gap-1">
          <label className={labelClassName} htmlFor={id("records")}>
            {copy.records}
          </label>
          <select
            className={fieldClassName}
            id={id("records")}
            value={texts.records}
            onChange={(event) => onChange({ ...texts, records: event.target.value as EquipmentRecordsChoice })}
          >
            {EQUIPMENT_RECORDS_CHOICES.map((choice) => (
              <option key={choice} value={choice}>
                {copy[choice]}
              </option>
            ))}
          </select>
        </div>
        {texts.records === "EXISTING" ? (
          <div className="grid w-72">
            <label className={labelClassName} htmlFor={`${id("record")}-button`}>
              {copy.record}
            </label>
            <EquipmentRecordSelect
              known={item.equipmentId && item.equipmentName ? { id: item.equipmentId, name: item.equipmentName } : null}
              name={id("record")}
              selectedId={texts.equipmentId}
              workspaceSlug={workspaceSlug}
              onSelect={(record) => onChange({ ...texts, equipmentId: record?.id ?? "" })}
            />
          </div>
        ) : (
          <>
            <div className="grid w-36 gap-1">
              <label className={labelClassName} htmlFor={id("months")}>
                {copy.warrantyMonths}
              </label>
              <input
                className={fieldClassName}
                id={id("months")}
                inputMode="numeric"
                placeholder={copy.warrantyMonthsPlaceholder}
                type="text"
                value={texts.warrantyMonths}
                onChange={(event) => onChange({ ...texts, warrantyMonths: event.target.value, warrantyEndsOn: "" })}
              />
            </div>
            <div className="grid w-40 gap-1">
              <label className={labelClassName} htmlFor={id("warranty")}>
                {copy.warrantyEndsOn}
              </label>
              <input
                className={fieldClassName}
                id={id("warranty")}
                type="date"
                value={texts.warrantyEndsOn}
                onChange={(event) => onChange({ ...texts, warrantyEndsOn: event.target.value, warrantyMonths: "" })}
              />
            </div>
          </>
        )}
      </div>
      {count > 0 ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3">
          {Array.from({ length: count }, (_, index) => (
            <div key={index} className="grid gap-1">
              <label className={labelClassName} htmlFor={id(`serial-${index}`)}>
                {count === 1 ? copy.serialNumber : copy.serialNumberOf.replace("{number}", String(index + 1))}
              </label>
              <input
                autoComplete="off"
                className={fieldClassName}
                id={id(`serial-${index}`)}
                type="text"
                value={texts.serialNumbers[index] ?? ""}
                onChange={(event) => {
                  const serialNumbers = Array.from({ length: count }, (_value, at) => texts.serialNumbers[at] ?? "");
                  serialNumbers[index] = event.target.value;
                  onChange({ ...texts, serialNumbers });
                }}
              />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
