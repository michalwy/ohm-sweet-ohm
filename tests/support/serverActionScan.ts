import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";

/**
 * Reading the app's server actions from its source (#276), as Next.js does: every exported value of a
 * module whose first statement is `"use server"`. Shared by the MCP coverage check
 * (`tests/unit/mcpCoverage.test.ts`) and the workspace isolation suite's completeness check (#551).
 */

function isUseServerDirective(statement: ts.Statement | undefined) {
  return (
    statement !== undefined &&
    ts.isExpressionStatement(statement) &&
    ts.isStringLiteral(statement.expression) &&
    statement.expression.text === "use server"
  );
}

function hasExportModifier(statement: ts.Statement) {
  return (
    ts.canHaveModifiers(statement) &&
    (ts.getModifiers(statement) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  );
}

function hasDefaultModifier(statement: ts.Statement) {
  return (
    ts.canHaveModifiers(statement) &&
    (ts.getModifiers(statement) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)
  );
}

/**
 * What a source file publishes as server actions: for a `"use server"` module its exported values
 * (types are erased, so they are not actions), and for any module the functions with an inline
 * `"use server"` directive, which this check does not cover and so reports.
 */
export function readServerActions(fileName: string, source: string) {
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const actions: string[] = [];
  const inline: string[] = [];

  if (isUseServerDirective(sourceFile.statements[0])) {
    for (const statement of sourceFile.statements) {
      if (ts.isExportDeclaration(statement)) {
        if (!statement.isTypeOnly && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
          for (const element of statement.exportClause.elements) {
            if (!element.isTypeOnly) actions.push(element.name.text);
          }
        } else if (!statement.isTypeOnly) {
          actions.push(`* from ${statement.moduleSpecifier?.getText(sourceFile) ?? "?"}`);
        }
      } else if (ts.isExportAssignment(statement)) {
        actions.push("default");
      } else if (hasExportModifier(statement)) {
        if (ts.isFunctionDeclaration(statement)) {
          actions.push(hasDefaultModifier(statement) ? "default" : (statement.name?.text ?? "default"));
        } else if (ts.isVariableStatement(statement)) {
          for (const declaration of statement.declarationList.declarations) {
            actions.push(declaration.name.getText(sourceFile));
          }
        } else if (ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)) {
          actions.push(statement.name?.text ?? "default");
        }
        // Type aliases and interfaces are erased: not actions.
      }
    }
  }

  const visit = (node: ts.Node) => {
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node)) &&
      node.body &&
      ts.isBlock(node.body) &&
      isUseServerDirective(node.body.statements[0])
    ) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      inline.push(`${fileName}:${line + 1}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return { actions, inline };
}

export function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [full] : [];
  });
}

export function scanServerActions() {
  const actions = new Map<string, string[]>();
  const inline: string[] = [];

  for (const file of sourceFiles("src")) {
    const relative = file.split(path.sep).join("/");
    const found = readServerActions(relative, readFileSync(file, "utf8"));
    if (found.actions.length > 0) actions.set(relative, found.actions);
    inline.push(...found.inline);
  }

  return { actions, inline };
}
