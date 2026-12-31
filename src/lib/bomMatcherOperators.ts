import type { AttributeValueType } from "@/server/parts/attributeValues";

// Isomorphic: how a BOM line's matcher compares an attribute's value (`bomMatcherEvaluation.ts` does it).

export type MatcherOperator = "EQ" | "NEQ" | "LT" | "LTE" | "GT" | "GTE";

/** Operators each attribute type accepts. Ordering operators only apply to numbers. */
export const MATCHER_OPERATORS_BY_TYPE: Record<AttributeValueType, MatcherOperator[]> = {
  TEXT: ["EQ", "NEQ"],
  CHOICE: ["EQ", "NEQ"],
  BOOLEAN: ["EQ", "NEQ"],
  NUMBER: ["EQ", "NEQ", "LT", "LTE", "GT", "GTE"],
  QUANTITY: ["EQ", "NEQ", "LT", "LTE", "GT", "GTE"]
};

export const MATCHER_OPERATOR_SYMBOLS: Record<MatcherOperator, string> = {
  EQ: "=",
  NEQ: "≠",
  LT: "<",
  LTE: "≤",
  GT: ">",
  GTE: "≥"
};
