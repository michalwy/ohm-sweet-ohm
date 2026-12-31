"use client";

import { LabelWithError } from "@/app/dialog-shell";
import { describeParameterProblem } from "@/app/parameter-problems";
import {
  describeParameterLimits,
  parameterLabel,
  readTypedValues,
  shownParameterValues,
  type TypedParameterValues
} from "@/lib/designParameterValues";
import type { DesignParameterSummary } from "@/server/designs/designParameters";

// A field for each parameter of a design, filled in with its default (#828): beside the target quantity of a
// shortage analysis, in New build and for a new variant. A design without parameters shows none.

type FieldsProps = {
  parameters: DesignParameterSummary[];
  /** What was typed; the rest stands at its default. */
  typed: TypedParameterValues;
  onChange: (typed: Record<string, string>) => void;
  /** Starts the id of every field. */
  idPrefix: string;
};

const colors =
  "border bg-[var(--color-bg-input)] text-sm text-[var(--color-text-primary)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)]";
const borderOf = (isRefused: boolean) => (isRefused ? "border-[var(--color-error)]" : "border-[var(--color-border-strong)]");

function ValueInput({
  parameter,
  id,
  value,
  isRefused,
  className,
  onValueChange
}: {
  parameter: DesignParameterSummary;
  id: string;
  value: string;
  isRefused: boolean;
  className: string;
  onValueChange: (value: string) => void;
}) {
  const field = {
    id,
    value,
    "aria-invalid": isRefused || undefined,
    className: `${colors} ${borderOf(isRefused)} ${className}`
  };
  if (parameter.allowedValues.length === 0) {
    // A quantity may have a prefix and its unit, `4.7 kΩ`, which a keypad of digits does not have.
    const inputMode = parameter.attribute?.type === "QUANTITY" ? "text" : "decimal";
    return <input {...field} autoComplete="off" inputMode={inputMode} type="text" onChange={(event) => onValueChange(event.target.value)} />;
  }
  // A variant keeps its values when the list changes, so what it brings may be none of them.
  const options = parameter.allowedValues.includes(value) ? parameter.allowedValues : [value, ...parameter.allowedValues];
  return (
    <select {...field} onChange={(event) => onValueChange(event.target.value)}>
      {options.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  );
}

/** Cells of a dialog's `dialogFieldGridClassName`. */
export function ParameterValueFields({ parameters, typed, onChange, idPrefix }: FieldsProps) {
  const shown = shownParameterValues(parameters, typed);
  const { refused } = readTypedValues(parameters, typed);

  return parameters.map((parameter) => {
    const { symbol } = parameter;
    const id = `${idPrefix}-${symbol}`;
    const refusal = refused[symbol];
    const limits = parameter.allowedValues.length > 0 ? "" : describeParameterLimits(parameter);
    return (
      <div key={symbol}>
        <LabelWithError error={refusal && describeParameterProblem(refusal.code, refusal.details)} htmlFor={id}>
          {parameterLabel(parameter)}
          {limits ? <span className="ml-2 font-normal text-[var(--color-text-muted)]">{limits}</span> : null}
        </LabelWithError>
        <ValueInput
          className="mt-1 h-10 w-full rounded-md px-3"
          id={id}
          isRefused={refusal !== undefined}
          parameter={parameter}
          value={shown[symbol]!}
          onValueChange={(value) => onChange({ ...typed, [symbol]: value })}
        />
      </div>
    );
  });
}

/** Side by side with their names, for the bar over a table; what is wrong is said below it (`describeRefusedValues`). */
export function ParameterValueBar({ parameters, typed, onChange, idPrefix }: FieldsProps) {
  const shown = shownParameterValues(parameters, typed);
  const { refused } = readTypedValues(parameters, typed);

  return parameters.map((parameter) => {
    const { symbol } = parameter;
    const id = `${idPrefix}-${symbol}`;
    return (
      <label key={symbol} className="flex items-center gap-2 text-sm font-medium text-[var(--color-text-secondary)]" htmlFor={id}>
        {parameterLabel(parameter)}
        <ValueInput
          className={`min-h-8 rounded-md px-2 py-1 ${parameter.allowedValues.length > 0 ? "" : "w-20 text-right"}`}
          id={id}
          isRefused={refused[symbol] !== undefined}
          parameter={parameter}
          value={shown[symbol]!}
          onValueChange={(value) => onChange({ ...typed, [symbol]: value })}
        />
      </label>
    );
  });
}

/** Why the values cannot be used, or null when they can. */
export function describeRefusedValues(parameters: DesignParameterSummary[], typed: TypedParameterValues): string | null {
  const reasons = Object.values(readTypedValues(parameters, typed).refused).map(({ code, details }) =>
    describeParameterProblem(code, details)
  );
  return reasons.length > 0 ? reasons.join(" ") : null;
}
