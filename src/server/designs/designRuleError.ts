/**
 * A refusal of a design's rules that says what it is about beside its code: which parameter, which BOM line
 * (#826). The API passes the details on, and so does the save of a whole BOM.
 */
export class DesignRuleError extends Error {
  constructor(
    code: string,
    readonly details: Record<string, string>
  ) {
    super(code);
    this.name = "DesignRuleError";
  }
}
