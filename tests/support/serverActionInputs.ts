import { readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";

import { scanServerActions } from "./serverActionScan";

/**
 * What every server action takes, read from its types (#676, ADR 0051). A page opened before an update
 * calls the new version with what the old one took, so an action's input may only change in a way such
 * a call can follow. `tests/unit/serverActionInputs.test.ts` compares it with the record beside it.
 */

/**
 * A type as JSON: `"string"`, `"\"DRAFT\""`; `["|", a, b]` one of; `["[]", a]` a list; an object by its
 * properties, `"name?"` for one that may be left out.
 */
export type Shape = string | Shape[] | { [property: string]: Shape };
export type InputRecord = Record<string, Shape>;

const root = path.resolve(import.meta.dirname, "../..");
const NAMED_TYPES = new Set(["Date", "File", "FormData", "Blob"]);

function readShape(checker: ts.TypeChecker, type: ts.Type, at: ts.Node, above: ts.Type[]): Shape {
  const inner = (next: ts.Type) => readShape(checker, next, at, [...above, type]);

  if (type.isUnion()) {
    const members = new Map(
      type.types.map((member) => {
        const shape = readShape(checker, member, at, above);
        return [JSON.stringify(shape), shape];
      })
    );
    const shapes = [...members.keys()].sort().map((key) => members.get(key)!);
    return shapes.length === 1 ? shapes[0] : ["|", ...shapes];
  }

  if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) {
    return checker.typeToString(type);
  }

  if (above.includes(type)) {
    return `^${above.length - above.indexOf(type)}`;
  }

  const name = type.symbol?.name ?? "";

  if (NAMED_TYPES.has(name)) {
    return name;
  }

  if (checker.isTupleType(type)) {
    return ["[,]", ...checker.getTypeArguments(type as ts.TypeReference).map(inner)];
  }

  if (checker.isArrayType(type)) {
    return ["[]", ...checker.getTypeArguments(type as ts.TypeReference).map(inner)];
  }

  const properties: Array<[string, Shape]> = checker.getPropertiesOfType(type).map((property) => {
    const isOptional = (property.flags & ts.SymbolFlags.Optional) !== 0;
    const shape = inner(checker.getTypeOfSymbolAtLocation(property, at));
    return isOptional ? [`${property.name}?`, withoutUndefined(shape)] : [property.name, shape];
  });

  for (const index of checker.getIndexInfosOfType(type)) {
    properties.push([`[${checker.typeToString(index.keyType)}]?`, inner(index.type)]);
  }

  return Object.fromEntries(properties.sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** `name?: string` reads as `string | undefined`; the question mark says it already. */
function withoutUndefined(shape: Shape): Shape {
  if (!Array.isArray(shape) || shape[0] !== "|") {
    return shape;
  }

  const rest = shape.filter((member) => member !== "undefined");
  return rest.length === 2 ? rest[1] : rest;
}

/**
 * A form's fields are not in its type, so they are read from the module: a field the module asks
 * `formData.has("…")` about may be left out.
 */
export function readFormFields(source: string): Shape {
  const names = new Set(
    [...source.matchAll(/formData,\s*"([^"]+)"|formData\s*\.(?:get|getAll|has)\("([^"]+)"\)/g)].map(
      (match) => match[1] ?? match[2]
    )
  );
  const optional = new Set([...source.matchAll(/formData\s*\.has\("([^"]+)"\)/g)].map((match) => match[1]));

  return Object.fromEntries([...names].sort().map((name) => [optional.has(name) ? `${name}?` : name, "field"]));
}

/** The input of every server action of the app, by `file#name`. */
export function readServerActionInputs(): InputRecord {
  const config = ts.getParsedCommandLineOfConfigFile(path.join(root, "tsconfig.json"), { noEmit: true }, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    }
  });
  const { actions } = scanServerActions();
  const files = [...actions.keys()];
  const program = ts.createProgram(files.map((file) => path.join(root, file)), config!.options);
  const checker = program.getTypeChecker();
  const record: InputRecord = {};

  for (const [file, names] of actions) {
    const sourceFile = program.getSourceFile(path.join(root, file))!;
    const exported = new Map(
      checker.getExportsOfModule(checker.getSymbolAtLocation(sourceFile)!).map((symbol) => [symbol.name, symbol])
    );
    let takesForm = false;

    for (const name of names) {
      const symbol = exported.get(name)!;
      const signature = checker.getTypeOfSymbolAtLocation(symbol, sourceFile).getCallSignatures()[0];
      const parameters = signature.parameters.map((parameter, index): [string, Shape] => {
        const declaration = parameter.valueDeclaration as ts.ParameterDeclaration | undefined;
        const isOptional = Boolean(declaration?.questionToken ?? declaration?.initializer);
        const shape = readShape(checker, checker.getTypeOfSymbolAtLocation(parameter, sourceFile), sourceFile, []);
        return isOptional ? [`${index}?`, withoutUndefined(shape)] : [`${index}`, shape];
      });

      takesForm ||= parameters.some(([, shape]) => shape === "FormData");
      record[`${file}#${name}`] = Object.fromEntries(parameters);
    }

    if (takesForm) {
      record[`${file} form fields`] = readFormFields(readFileSync(path.join(root, file), "utf8"));
    }
  }

  return record;
}

/** Why a call made with `before` cannot be followed by code that takes `after`; empty when it can. */
export function findInputBreaks(before: Shape, after: Shape, at = ""): string[] {
  const here = at || "input";

  if (JSON.stringify(before) === JSON.stringify(after) || after === "unknown" || after === "any") {
    return [];
  }

  if (Array.isArray(before) && before[0] === "|") {
    return before.slice(1).flatMap((member) => findInputBreaks(member, after, at));
  }

  if (Array.isArray(after) && after[0] === "|") {
    const answers = after.slice(1).map((member) => findInputBreaks(before, member, at));
    return answers.some((breaks) => breaks.length === 0)
      ? []
      : [`${here}: ${JSON.stringify(before)} is no longer taken`];
  }

  if (typeof before === "string" && typeof after === "string") {
    const isWider =
      (after === "string" && before.startsWith('"')) || (after === "number" && /^-?[\d.]+$/.test(before));
    return isWider ? [] : [`${here}: was ${before}, is ${after}`];
  }

  if (Array.isArray(before) && Array.isArray(after) && before[0] === after[0] && before.length === after.length) {
    return before.slice(1).flatMap((element, index) => findInputBreaks(element, after[index + 1], `${at}[]`));
  }

  if (typeof before === "string" || typeof after === "string" || Array.isArray(before) || Array.isArray(after)) {
    return [`${here}: was ${JSON.stringify(before)}, is ${JSON.stringify(after)}`];
  }

  const plain = (key: string) => key.replace(/\?$/, "");
  const under = (key: string) => (at ? `${at}.${plain(key)}` : plain(key));
  const breaks: string[] = [];

  for (const [key, shape] of Object.entries(before)) {
    const name = plain(key);

    if (name in after && key.endsWith("?")) {
      breaks.push(`${under(key)}: could be left out, now it cannot`);
    } else if (!(name in after) && !(`${name}?` in after)) {
      breaks.push(`${under(key)}: is gone, and what an open page sends in it would be dropped`);
    } else {
      breaks.push(...findInputBreaks(shape, after[name] ?? after[`${name}?`], under(key)));
    }
  }

  for (const key of Object.keys(after)) {
    if (!key.endsWith("?") && !(key in before) && !(`${key}?` in before)) {
      breaks.push(`${under(key)}: is new and an open page does not send it`);
    }
  }

  return breaks;
}

/** One action a line, so that a diff names the actions touched. */
export function formatInputRecord(record: InputRecord) {
  const lines = Object.keys(record)
    .sort()
    .map((key) => `  ${JSON.stringify(key)}: ${JSON.stringify(record[key])}`);
  return `{\n${lines.join(",\n")}\n}\n`;
}
