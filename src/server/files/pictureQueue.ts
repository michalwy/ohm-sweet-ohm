import type { PgBoss } from "pg-boss";

import type { JobKind } from "@/server/jobs/jobClasses";
import { sendJob } from "@/server/jobs/jobQueue";

export const PICTURE_PREPARATION_JOB = "picture-preparation" satisfies JobKind;

/** One picture; without a picture, the worker looks for all that wait. */
export type PicturePreparationJobData = { workspaceId?: string; fileId?: string };

/** Who added it is looking at the page where it will appear. */
export async function queuePicturePreparation(
  boss: PgBoss,
  picture: { workspaceId: string; fileId: string }
): Promise<void> {
  await boss.createQueue(PICTURE_PREPARATION_JOB);
  await sendJob(boss, PICTURE_PREPARATION_JOB, picture satisfies PicturePreparationJobData, "interactive");
}
