import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { outputJoinsSql, outputPartSql } from "@/server/builds/buildOutput";
import { toParameterValue } from "@/server/designs/designParameters";
import { describeValues } from "@/server/designs/designVariants";

/** What a build is known by wherever it is shown: the design and revision, the values it is for, what it makes. */
export type BuildHead = {
  designName: string;
  revisionNumber: number;
  /** `SYMBOL=value` for each of the design's parameters (#827); none for a build without a variant. */
  parameterValues: string[];
};

type OutputPart = { id: string; catalogNumber: string };

/**
 * The builds with their heads and output parts, all in one query: as relations they would be seven (#579).
 * One deleted since it was read is left out.
 */
export async function withBuildHeads<T extends { id: string }>(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  builds: T[]
): Promise<Array<T & { head: BuildHead; outputPart: OutputPart }>> {
  if (builds.length === 0) return [];
  const rows = await db.$queryRaw<
    Array<{
      buildId: string;
      designName: string;
      revisionNumber: number;
      values: Array<{
        symbol: string;
        value: string;
        choiceOptionId: string | null;
        label: string | null;
        baseUnitSymbol: string | null;
        displayUnitSymbol: string | null;
      }> | null;
      outputPartId: string;
      catalogNumber: string;
    }>
  >`
    SELECT b."id" AS "buildId", output_design."name" AS "designName", output_revision."revisionNumber",
      output_part."id" AS "outputPartId", output_part."catalogNumber",
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'symbol', parameter."symbol", 'value', variant_value."value"::text,
            'choiceOptionId', variant_value."choiceOptionId", 'label', choice."label",
            'baseUnitSymbol', attribute."baseUnitSymbol", 'displayUnitSymbol', attribute."displayUnitSymbol"
          )
          ORDER BY parameter."sortOrder", parameter."symbol" COLLATE "C"
        )
        FROM "DesignVariantValue" variant_value
        JOIN "DesignParameter" parameter ON parameter."id" = variant_value."parameterId"
        LEFT JOIN "Attribute" attribute ON attribute."id" = parameter."attributeId"
        LEFT JOIN "AttributeChoiceOption" choice ON choice."id" = variant_value."choiceOptionId"
        WHERE variant_value."variantId" = b."variantId"
      ) AS "values"
    FROM "Build" b
    ${outputJoinsSql}
    JOIN "Part" output_part ON output_part."id" = ${outputPartSql}
    WHERE b."id" = ANY(${builds.map(({ id }) => id)})
  `;
  const byId = new Map(rows.map((row) => [row.buildId, row]));
  return builds.flatMap((build) => {
    const row = byId.get(build.id);
    if (!row) return [];
    const { designName, revisionNumber, values, outputPartId, catalogNumber } = row;
    const parameterValues = describeValues(
      (values ?? []).map(({ symbol, value, choiceOptionId, label, ...units }) => [
        symbol,
        toParameterValue(units, { value: new Prisma.Decimal(value), choiceOptionId }, label ?? undefined)
      ])
    );
    return [{ ...build, head: { designName, revisionNumber, parameterValues }, outputPart: { id: outputPartId, catalogNumber } }];
  });
}
