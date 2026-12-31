import assert from "node:assert/strict";

import { createBomLineItem } from "../../src/server/designs/bomLineItems";
import type { DesignParameterInput } from "../../src/server/designs/designParameters";
import { createDesign } from "../../src/server/designs/designs";
import { analyzeShortage } from "../../src/server/designs/shortageAnalysis";
import { createInventoryEntry } from "../../src/server/inventory/entryMutations";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";

/** A workspace with a cord whose cable depends on its length: for the tests of #826 and #827 (ADR 0055). */

export const LENGTH: DesignParameterInput = {
  name: "Length",
  symbol: "L",
  unit: "m",
  defaultValue: "1",
  minValue: "0.1",
  maxValue: "10"
};
export const WIRES: DesignParameterInput = { name: "Wires", symbol: "N", defaultValue: "2", allowedValues: ["0", "2", "3"] };

export async function setup(label: string) {
  const { workspace, owner } = await createApiTestWorkspace(`params-${label}`);
  const scope = { userId: owner.id, workspaceId: workspace.id };
  const workspaceId = workspace.id;
  const named = (name: string) => ({ workspaceId, name, normalizedName: name.toLowerCase() });
  const metre = await prisma.unit.create({ data: { ...named("Metre"), symbol: "m", allowsFraction: true } });
  const piece = await prisma.unit.create({ data: { ...named("Piece"), symbol: "pcs", allowsFraction: false } });
  const maker = await prisma.organization.create({ data: named("Acme") });
  const location = await prisma.storageLocation.create({ data: { ...named("Shelf"), isAssignable: true } });
  const part = async (catalogNumber: string, divisible: boolean, onHand = 0) => {
    const { id } = await prisma.part.create({
      data: { workspaceId, unitId: divisible ? metre.id : piece.id, manufacturerId: maker.id, catalogNumber, divisible }
    });
    if (onHand) {
      await createInventoryEntry({ workspaceId, partId: id, entryType: "RECEIPT", quantity: String(onHand), toLocationId: location.id });
    }
    return id;
  };
  const design = async (name: string, parameters?: DesignParameterInput[]) => {
    const created = await createDesign({
      ...scope,
      workspaceName: workspace.name,
      name,
      catalogNumber: `${name}-${uniqueSuffix()}`,
      unitId: piece.id,
      parameters
    });
    assert.ok(created.ok, JSON.stringify(created));
    const row = await prisma.design.findUniqueOrThrow({ where: { id: created.id }, include: { revisions: true } });
    return { designId: row.id, revisionId: row.revisions[0]!.id, outputPartId: row.outputPartId };
  };
  const line = async (revisionId: string, designators: string, pinnedPartId: string, quantityPerDesignator?: string) => {
    const created = await createBomLineItem({ ...scope, revisionId, input: { designators, pinnedPartId, quantityPerDesignator, matchers: [] } });
    assert.ok(created.ok, JSON.stringify(created));
    return created.data.id;
  };
  const analyze = (revisionId: string, targetQuantity: number, parameterValues?: Record<string, string>) =>
    analyzeShortage({ ...scope, revisionId, targetQuantity, parameterValues });
  const parametersOf = async (designId: string) =>
    (await prisma.designParameter.findMany({ where: { designId }, orderBy: { sortOrder: "asc" } })).map(
      ({ symbol, defaultValue }) => `${symbol}=${defaultValue.toFixed()}`
    );
  return { scope, workspace, workspaceId, ownerId: owner.id, locationId: location.id, part, design, line, analyze, parametersOf };
}

export type Fixture = Awaited<ReturnType<typeof setup>>;

/** A cord: its cable a little longer than the cord, one plug, and wires of which there may be none. */
export async function cord(f: Fixture, onHand = 0) {
  const [cable, plug, wire] = [await f.part("CABLE", true, onHand), await f.part("PLUG", false), await f.part("WIRE", true)];
  const made = await f.design("Cord", [LENGTH, WIRES]);
  const cableLine = await f.line(made.revisionId, "W1", cable, "L + 0.02");
  await f.line(made.revisionId, "P1", plug);
  const wireLine = await f.line(made.revisionId, "W2, W3", wire, "N * L");
  return { ...made, cable, plug, wire, cableLine, wireLine };
}

export type Analysis = Awaited<ReturnType<typeof analyzeShortage>>;
export const needs = (analysis: Analysis) => analysis.lines.map(({ designators, requiredQty }) => [designators, requiredQty]);
export const toBuy = (analysis: Analysis) => analysis.procurement.map(({ catalogNumber, shortageQty }) => [catalogNumber, shortageQty]);

/** The refusal's code, and whatever it names. */
export async function refusal(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    return { code: (error as Error).message, ...(error as { details?: Record<string, string> }).details };
  }
  throw new assert.AssertionError({ message: "nothing was refused" });
}
