import "server-only";

import { Prisma } from "@/generated/prisma/client";

/**
 * Parts' stored attribute values as they are shown, in SQL (#764, #762). A choice is shown with its
 * option's label as it is now, several options as one text in the attribute's option order
 * ("I2C, SPI"); the text stored beside them is not used while an option is.
 */

export type ShownAttributeValue = {
  attributeId: string;
  displayValue: string;
  /** The options one by one, for an attribute that allows several (#762); `displayValue` joins them. */
  options?: string[];
};

/** Between the options of a value that has several. */
const OPTION_SEPARATOR = ", ";

/** The labels of all options of the value `pav`, in the attribute's option order. */
const optionLabelsSql = Prisma.sql`ARRAY(
  SELECT chosen."label" FROM "AttributeChoiceOption" chosen
  WHERE chosen."id" = ANY(ARRAY(
    SELECT further."choiceOptionId" FROM "PartAttributeFurtherOption" further
    WHERE further."partAttributeValueId" = pav."id"
  ) || pav."choiceOptionId")
  ORDER BY chosen."sortOrder", chosen."label", chosen."id"
)`;

/** The shown text of the value `pav`, whose option (or its first of several) is `aco`. */
export const shownValueSql = Prisma.sql`COALESCE(
  CASE WHEN pav."id" IN (SELECT "partAttributeValueId" FROM "PartAttributeFurtherOption")
    THEN array_to_string(${optionLabelsSql}, ${Prisma.raw(`'${OPTION_SEPARATOR}'`)}) END,
  aco."label",
  pav."displayValue"
)`;

/** By part id, in one query for all of them, each part's by attribute name. */
export async function readShownAttributeValues(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  partIds: string[]
): Promise<Map<string, ShownAttributeValue[]>> {
  const valuesByPartId = new Map<string, ShownAttributeValue[]>(partIds.map((id) => [id, []]));

  if (partIds.length === 0) {
    return valuesByPartId;
  }

  const rows = await db.$queryRaw<
    Array<{ partId: string; attributeId: string; displayValue: string; options: string[] | null }>
  >`
    SELECT pav."partId", pav."attributeId", ${shownValueSql} AS "displayValue",
      CASE WHEN a."allowsSeveralOptions" THEN ${optionLabelsSql} END AS "options"
    FROM "PartAttributeValue" pav
    JOIN "Attribute" a ON a."id" = pav."attributeId"
    LEFT JOIN "AttributeChoiceOption" aco ON aco."id" = pav."choiceOptionId"
    WHERE pav."partId" = ANY(${partIds}) AND ${shownValueSql} IS NOT NULL
    ORDER BY a."name", pav."id"
  `;

  for (const { partId, attributeId, displayValue, options } of rows) {
    valuesByPartId.get(partId)?.push({ attributeId, displayValue, ...(options ? { options } : {}) });
  }

  return valuesByPartId;
}

/**
 * The parts found by a search for text that runs over the options of one value ("C, S" in
 * "I2C, SPI"). Such a text holds the separator's comma; without one there is nothing to ask for, and
 * a text within one label is found by that label.
 */
export async function findPartIdsByJoinedOptions(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  workspaceId: string,
  searchText: string
): Promise<string[]> {
  if (!searchText.includes(OPTION_SEPARATOR.trim())) {
    return [];
  }

  const pattern = `%${searchText.replace(/[\\%_]/g, "\\$&")}%`;
  const rows = await db.$queryRaw<Array<{ partId: string }>>`
    SELECT DISTINCT pav."partId"
    FROM "PartAttributeValue" pav
    WHERE pav."workspaceId" = ${workspaceId}
      AND pav."id" IN (SELECT "partAttributeValueId" FROM "PartAttributeFurtherOption")
      AND array_to_string(${optionLabelsSql}, ${Prisma.raw(`'${OPTION_SEPARATOR}'`)}) ILIKE ${pattern}
  `;

  return rows.map((row) => row.partId);
}

/** Parts whose value of the attribute has this option, also among others (the owner, 2026-12-30, #762). */
export function hasOptionWhere(attributeId: string, choiceOptionId: string): Prisma.PartWhereInput {
  return {
    attributeValues: {
      some: {
        attributeId,
        OR: [{ choiceOptionId }, { furtherOptions: { some: { choiceOptionId } } }]
      }
    }
  };
}
