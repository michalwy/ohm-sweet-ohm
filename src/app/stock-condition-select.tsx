"use client";

import { STOCK_CONDITIONS, type StockCondition } from "@/lib/stockConditions";
import { STOCK_CONDITION_LABELS } from "@/app/stock-condition-copy";

/** A choice of one condition of stock (#627); `quantities` adds how many pieces each has. */
export function StockConditionSelect({
  ariaLabel,
  className,
  conditions = STOCK_CONDITIONS,
  disabled,
  onChange,
  placeholder,
  quantities,
  value
}: {
  ariaLabel?: string;
  className: string;
  conditions?: readonly StockCondition[];
  disabled?: boolean;
  onChange: (condition: StockCondition | "") => void;
  /** Offered as an empty first option when given. */
  placeholder?: string;
  quantities?: ReadonlyMap<StockCondition, string>;
  value: StockCondition | "";
}) {
  return (
    <select
      aria-label={ariaLabel}
      className={className}
      disabled={disabled}
      onChange={(event) => onChange(event.currentTarget.value as StockCondition | "")}
      value={value}
    >
      {placeholder === undefined ? null : <option value="">{placeholder}</option>}
      {conditions.map((condition) => (
        <option key={condition} value={condition}>
          {STOCK_CONDITION_LABELS[condition]}
          {quantities?.has(condition) ? ` (${quantities.get(condition)})` : ""}
        </option>
      ))}
    </select>
  );
}
