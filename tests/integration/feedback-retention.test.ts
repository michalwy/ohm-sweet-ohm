import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import { reopenMyFeedback } from "../../src/server/feedback/feedbackConversation";
import { updateFeedbackReport } from "../../src/server/feedback/feedbackReports";
import { deleteOldClosedFeedback } from "../../src/server/feedback/feedbackRetention";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { prisma } from "./ownerPrisma";

/**
 * Deleting closed feedback reports after a set time (#668). It works on every report in the
 * database, which other suites use at the same time, so the time set here is far longer than the age
 * of any report they make, and every assertion is about this suite's own reports.
 */

process.env.OSO_FEEDBACK_ENABLED = "1";

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const DAYS = 4000;
const now = new Date();
const old = new Date(now.getTime() - DAYS * DAY_MS);
const young = new Date(old.getTime() + MINUTE_MS);
const set = { OSO_FEEDBACK_RETENTION_DAYS: String(DAYS) };

after(async () => {
  await prisma.$disconnect();
});

type Status = "new" | "triaged" | "in_progress" | "waiting" | "resolved" | "dismissed";

/** A report made long ago, with two files and two comments. */
async function createReport(status: Status, closedAt: Date | null, userId?: string) {
  const { id } = await prisma.feedbackReport.create({
    data: {
      kind: "problem",
      message: `retention ${uniqueSuffix()}`,
      status,
      closedAt,
      deliveredAt: status === "resolved" ? closedAt : null,
      userId,
      appVersion: "test",
      context: {},
      createdAt: new Date(old.getTime() - 100 * DAY_MS),
      attachments: {
        create: ["one.txt", "two.txt"].map((fileName) => ({
          fileName,
          contentType: "application/octet-stream",
          size: 3,
          data: Buffer.from("abc")
        }))
      },
      comments: {
        create: [
          { author: "admin", body: "Which part?" },
          { author: "reporter", body: "This one." }
        ]
      }
    },
    select: { id: true }
  });

  return id;
}

/** What is left of a report: itself, its files and its comments. */
async function left(id: string) {
  const [report, files, comments] = await Promise.all([
    prisma.feedbackReport.count({ where: { id } }),
    prisma.feedbackAttachment.count({ where: { reportId: id } }),
    prisma.feedbackComment.count({ where: { reportId: id } })
  ]);

  return { report, files, comments };
}

const WHOLE = { report: 1, files: 2, comments: 2 };
const GONE = { report: 0, files: 0, comments: 0 };

describe("deleting closed feedback reports (#668)", () => {
  test("a closed report goes with its files and comments once it is old enough; younger and open ones stay", async () => {
    const resolved = await createReport("resolved", old);
    const dismissed = await createReport("dismissed", new Date(old.getTime() - 50 * DAY_MS));
    const kept = [
      await createReport("resolved", young),
      await createReport("dismissed", young),
      await createReport("new", null),
      await createReport("triaged", null),
      await createReport("in_progress", null),
      await createReport("waiting", null),
      // An open status is enough to keep a report, whatever its closing time says.
      await createReport("new", old)
    ];

    assert.ok((await deleteOldClosedFeedback(now, set)) >= 2);

    assert.deepEqual(await left(resolved), GONE);
    assert.deepEqual(await left(dismissed), GONE);

    for (const id of kept) {
      assert.deepEqual(await left(id), WHOLE);
    }
  });

  test("a reopened report stays, and counts from its next closing", async () => {
    const { owner } = await createApiTestWorkspace("feedback-retention");
    const id = await createReport("resolved", old, owner.id);
    // Reopened by its reporter a day after it was closed, long ago.
    await reopenMyFeedback(owner.id, id, "Still wrong", new Date(old.getTime() + DAY_MS));

    await deleteOldClosedFeedback(now, set);
    assert.deepEqual(await left(id), { ...WHOLE, comments: 3 });

    const closedAgain = new Date(old.getTime() + 10 * DAY_MS);
    await updateFeedbackReport(id, { status: "dismissed" }, closedAgain);

    await deleteOldClosedFeedback(now, set);
    assert.deepEqual(await left(id), { ...WHOLE, comments: 3 });

    await deleteOldClosedFeedback(new Date(now.getTime() + 10 * DAY_MS - 1), set);
    assert.deepEqual(await left(id), { ...WHOLE, comments: 3 });

    await deleteOldClosedFeedback(new Date(now.getTime() + 10 * DAY_MS), set);
    assert.deepEqual(await left(id), GONE);
  });

  test("nothing is deleted when the setting is missing or wrong", async () => {
    const id = await createReport("resolved", new Date(0));

    for (const value of [undefined, "", "0", "-1", "1.5", "30d", "true"]) {
      assert.equal(await deleteOldClosedFeedback(now, { OSO_FEEDBACK_RETENTION_DAYS: value }), 0, JSON.stringify(value));
    }

    assert.deepEqual(await left(id), WHOLE);
    await prisma.feedbackReport.delete({ where: { id } });
  });

  test("runs at the same time, and one after an unfinished one, delete what is due and nothing else", async () => {
    const due = [await createReport("resolved", old), await createReport("dismissed", old)];
    const kept = await createReport("resolved", young);

    await Promise.all([deleteOldClosedFeedback(now, set), deleteOldClosedFeedback(now, set)]);

    for (const id of due) {
      assert.deepEqual(await left(id), GONE);
    }

    // What an interrupted run left behind.
    const leftBehind = await createReport("resolved", old);
    await deleteOldClosedFeedback(now, set);
    assert.deepEqual(await left(leftBehind), GONE);
    assert.deepEqual(await left(kept), WHOLE);
  });
});
