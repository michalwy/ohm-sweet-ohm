import { Prisma } from "@/generated/prisma/client";

/**
 * Which part a build makes (#827, ADR 0055): its variant's, or the design's own when it names no variant,
 * as every build before variants and one of a design without parameters does. **Nothing else may reach a
 * build's output through its design**, or a variant's pieces and cost would go to another part.
 */

export const buildOutputSelect = {
  variant: { select: { outputPartId: true } },
  designRevision: { select: { design: { select: { outputPartId: true } } } }
} as const satisfies Prisma.BuildSelect;

export type BuildOutput = {
  variant: { outputPartId: string } | null;
  designRevision: { design: { outputPartId: string } };
};

export const getOutputPartId = ({ variant, designRevision }: BuildOutput): string =>
  variant?.outputPartId ?? designRevision.design.outputPartId;

/** The builds that make one of these parts. */
export const makesPart = (partIds: string[]) =>
  ({
    OR: [
      { variant: { outputPartId: { in: partIds } } },
      { variantId: null, designRevision: { design: { outputPartId: { in: partIds } } } }
    ]
  }) satisfies Prisma.BuildWhereInput;

/** The same in SQL: the output part of the build `b`, and what `b` has to be joined with for it. */
export const outputPartSql = Prisma.sql`COALESCE(output_variant."outputPartId", output_design."outputPartId")`;
export const outputJoinsSql = Prisma.sql`
  JOIN "DesignRevision" output_revision ON output_revision."id" = b."designRevisionId"
  JOIN "Design" output_design ON output_design."id" = output_revision."designId"
  LEFT JOIN "DesignVariant" output_variant ON output_variant."id" = b."variantId"`;
