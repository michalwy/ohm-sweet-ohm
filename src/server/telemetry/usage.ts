import "server-only";

import { workspaceDb } from "@/server/db/prisma";
import { getRequestOrigin } from "@/server/telemetry/requestOrigin";
import { countingSettings, sendUse } from "@/server/telemetry/telemetry";
import {
  eventNumber,
  heldProperties,
  workspacePseudonym,
  type UsageEvent,
  type UsageProperties
} from "@/server/telemetry/usageEvents";

/**
 * Counting use (#659, ADR 0054), where the installation is set up for it and the workspace has not switched
 * it off.
 */

/** Whether this installation counts use, and so whether a workspace has a switch to show. */
export function countsUse(): boolean {
  return countingSettings() !== null;
}

type Counted<TEvent extends UsageEvent> = {
  /** The workspace it was done in; null when it was done in none. */
  workspaceId: string | null;
  /** What was done, by the id of what was made or changed, so that it is counted once. Never sent. */
  work: string;
} & UsageProperties<TEvent>;

/**
 * Counts something that was done. **Call it after the work is kept**: behind the `await` of the
 * transaction, never in it. Returns at once and never throws. The workspace's switch is read each time, so
 * new events stop as soon as it is off.
 */
export function countUse<TEvent extends UsageEvent>(event: TEvent, counted: Counted<TEvent>): void {
  const settings = countingSettings();

  if (!settings) {
    return;
  }

  const { workspaceId, work, ...properties } = counted;
  // Asked for now, while the request it was done in is still the current one.
  const surface = getRequestOrigin()?.surface ?? "app";

  sendUse(settings, async () =>
    workspaceId !== null && !(await isCounted(workspaceId))
      ? null
      : {
          event,
          workspace: workspaceId === null ? null : workspacePseudonym(settings.key, workspaceId),
          uuid: eventNumber(settings.key, event, work),
          properties: { ...heldProperties(event, properties), surface }
        }
  );
}

async function isCounted(workspaceId: string): Promise<boolean> {
  const workspace = await workspaceDb(workspaceId).workspace.findUnique({
    where: { id: workspaceId },
    select: { isUsageCounted: true }
  });

  return workspace?.isUsageCounted ?? false;
}

/** The workspace's switch, for its settings page. */
export async function getUsageCounting(workspaceId: string): Promise<{ isOn: boolean } | null> {
  return countsUse() ? { isOn: await isCounted(workspaceId) } : null;
}

export async function setUsageCounting(workspaceId: string, isOn: boolean): Promise<void> {
  await workspaceDb(workspaceId).workspace.update({
    where: { id: workspaceId },
    data: { isUsageCounted: isOn }
  });
}
