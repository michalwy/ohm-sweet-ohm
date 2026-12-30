import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  AWAY_BEFORE_RENEWAL_MS,
  callFailure,
  createPageRenewal,
  isErrorCode,
  PAUSE_BETWEEN_RELOADS_MS,
  PAUSE_BETWEEN_SESSION_RENEWALS_MS,
  repeatDelay,
  shouldRepeatRead,
  type PageNotice
} from "../../src/app/page-renewal";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";

/** When an open page renews itself, and what it says when it cannot (#676, ADR 0051). */

function openPage(server: { build: string; fails?: boolean }) {
  const page = { now: 1_000_000, work: false, typedIn: null as Element | null, reloads: 0, lastReload: null as number | null, notices: [] as PageNotice[], refreshes: 0, sessionRenewals: 0, lastSessionRenewal: null as number | null };
  let whileAsked: () => void = () => {};
  const renewal = createPageRenewal({
    pageBuild: "old",
    serverBuild: async () => {
      whileAsked();
      if (server.fails) throw new TypeError("Failed to fetch");
      return server.build;
    },
    now: () => page.now,
    hasWork: (except) => page.work || (page.typedIn !== null && page.typedIn !== except),
    lastReload: () => page.lastReload,
    reload: () => {
      page.reloads += 1;
      page.lastReload = page.now;
    },
    refresh: () => {
      page.refreshes += 1;
    },
    notify: (notice) => page.notices.push(notice),
    lastSessionRenewal: () => page.lastSessionRenewal,
    renewSession: () => {
      page.sessionRenewals += 1;
      page.lastSessionRenewal = page.now;
    }
  });

  return {
    page,
    renewal,
    async away(milliseconds: number) {
      renewal.left();
      page.now += milliseconds;
      await renewal.returned();
    },
    whenAsked: (action: () => void) => {
      whileAsked = action;
    }
  };
}

describe("coming back to a page after an update (#676)", () => {
  test("it renews itself after a while away", async () => {
    const { page, away } = openPage({ build: "new" });
    await away(AWAY_BEFORE_RENEWAL_MS);
    assert.equal(page.reloads, 1);
    assert.deepEqual(page.notices, []);
  });

  test("not after a short look elsewhere, and the time counts from when the page was left", async () => {
    const { page, renewal, away } = openPage({ build: "new" });
    await away(AWAY_BEFORE_RENEWAL_MS - 1);
    assert.equal(page.reloads, 0);

    // A window that loses focus and is then hidden is left once.
    renewal.left();
    page.now += AWAY_BEFORE_RENEWAL_MS - 1;
    await away(1);
    assert.equal(page.reloads, 1);
  });

  test("not when the same version answers, or none", async () => {
    for (const server of [{ build: "old" }, { build: "" }, { build: "new", fails: true }]) {
      const { page, away } = openPage(server);
      await away(AWAY_BEFORE_RENEWAL_MS);
      assert.equal(page.reloads, 0);
    }
  });

  test("not over typed text, an open dialog or a save on its way", async () => {
    const { page, away } = openPage({ build: "new" });
    page.work = true;
    await away(AWAY_BEFORE_RENEWAL_MS);
    assert.equal(page.reloads, 0);
    assert.deepEqual(page.notices, [], "the page still works, so there is nothing to say");
  });

  test("not when the person has started to work before the answer came", async () => {
    const { page, renewal, away, whenAsked } = openPage({ build: "new" });
    whenAsked(() => renewal.used());
    await away(AWAY_BEFORE_RENEWAL_MS);
    assert.equal(page.reloads, 0);
  });

  test("never in a loop while two versions answer in turn", async () => {
    const { page, renewal } = openPage({ build: "new" });
    await renewal.readRefused();
    await renewal.readRefused();
    assert.equal(page.reloads, 1);
    assert.deepEqual(page.notices, ["page-too-old"]);

    page.now += PAUSE_BETWEEN_RELOADS_MS;
    await renewal.readRefused();
    assert.equal(page.reloads, 2);
  });
});

describe("a call that fails (#676)", () => {
  const tooOld = new UnrecognizedActionError('Server Action "40ab" was not found on the server.');

  test("why it failed is told apart", () => {
    assert.equal(callFailure(tooOld), "page-too-old");
    assert.equal(callFailure(new Error("part-not-found")), "refused");
    assert.equal(callFailure(Object.assign(new Error("An error occurred"), { digest: "123" })), "refused");
    assert.equal(callFailure(new TypeError("Failed to fetch")), "no-answer");
    assert.equal(callFailure(new Error("An unexpected response was received from the server.")), "no-answer");
    assert.equal(callFailure(new Error("error code: 502")), "no-answer");
    assert.ok(isErrorCode("BOM".toLowerCase()) && !isErrorCode("Something went wrong."));
  });

  test("a read waits out half a minute without an answer, and any other failure as briefly as before", () => {
    const waited = (error: Error) => {
      let failures = 0;
      let total = 0;
      while (shouldRepeatRead(failures, error)) total += repeatDelay(failures++);
      return total;
    };

    assert.equal(waited(new TypeError("Failed to fetch")), 31_000);
    assert.equal(waited(new Error("part-not-found")), 7_000);
    assert.equal(waited(tooOld), 7_000);
  });

  test("a read the server does not know renews the page, or says so when that would lose something", async () => {
    const idle = openPage({ build: "new" });
    await idle.renewal.readRefused();
    assert.equal(idle.page.reloads, 1);

    const typing = openPage({ build: "new" });
    typing.page.work = true;
    await typing.renewal.readRefused();
    assert.equal(typing.page.reloads, 0);
    assert.deepEqual(typing.page.notices, ["page-too-old"]);
  });

  test("a failed save is never silent, is said once, and never reloads the page", () => {
    const { page, renewal } = openPage({ build: "new" });
    renewal.saveFailed(tooOld, true);
    renewal.saveFailed(tooOld, false);
    renewal.saveFailed(new TypeError("Failed to fetch"), true);
    renewal.saveFailed(new TypeError("Failed to fetch"), false);
    renewal.saveFailed(new Error("part-not-found"), true);
    renewal.saveFailed(new Error("part-not-found"), false);
    assert.deepEqual(page.notices, ["page-too-old", "page-too-old", "no-answer", "save-refused"]);
    assert.equal(page.reloads, 0);
  });

  test("a page that broke renews itself only when the version changed", async () => {
    assert.equal(await openPage({ build: "new" }).renewal.broke(), true);
    assert.equal(await openPage({ build: "old" }).renewal.broke(), false);
  });
});

describe("a save that shows something only once (#688)", () => {
  test("refused as too old, it says so and never reloads", () => {
    const { page, renewal } = openPage({ build: "new" });
    renewal.saveRefusedAsTooOld();
    assert.deepEqual(page.notices, ["page-too-old"]);
    assert.equal(page.reloads, 0);
  });
});

describe("a save beside something that would be lost (#700)", () => {
  const form = {} as Element;
  const otherForm = {} as Element;

  test("it is held back on a page of another build, which says so and never reloads", async () => {
    const shown = openPage({ build: "new" });
    shown.page.work = true;
    assert.equal(await shown.renewal.holdsBackSave(), true);

    const typed = openPage({ build: "new" });
    typed.page.typedIn = otherForm;
    assert.equal(await typed.renewal.holdsBackSave(form), true);

    for (const { page } of [shown, typed]) {
      assert.deepEqual(page.notices, ["page-too-old"]);
      assert.equal(page.reloads, 0);
    }
  });

  test("it goes on when only the form being saved holds something, on the running version, and without an answer", async () => {
    const own = openPage({ build: "new" });
    own.page.typedIn = form;
    const current = openPage({ build: "old" });
    current.page.work = true;
    const silent = openPage({ build: "new", fails: true });
    silent.page.work = true;

    for (const { page, renewal } of [own, current, silent]) {
      assert.equal(await renewal.holdsBackSave(form), false);
      assert.deepEqual(page.notices, []);
    }
  });

  test("a page with nothing to lose does not ask which version answers", async () => {
    const { renewal, whenAsked } = openPage({ build: "new" });
    whenAsked(() => assert.fail("asked"));
    assert.equal(await renewal.holdsBackSave(form), false);
  });
});

describe("the session is renewed by the page (#702)", () => {
  test("when it is opened and when the person comes back, at most once an hour", async () => {
    const { page, renewal, away } = openPage({ build: "old" });
    renewal.opened();
    assert.equal(page.sessionRenewals, 1);

    await away(PAUSE_BETWEEN_SESSION_RENEWALS_MS - 1);
    assert.equal(page.sessionRenewals, 1);

    // Another tab, or a page opened anew, counts the same hour.
    renewal.opened();
    assert.equal(page.sessionRenewals, 1);

    await away(1);
    assert.equal(page.sessionRenewals, 2);
  });
});

describe("a save brings the page up to date (#702)", () => {
  test("always on the running version, and on an old page when nothing is lost by a full load", async () => {
    for (const [build, work] of [["old", false], ["old", true], ["new", false]] as const) {
      const { page, renewal } = openPage({ build });
      page.work = work;
      await renewal.saved();
      assert.deepEqual([page.refreshes, page.notices], [1, []]);
    }
  });

  test("an old page that holds something stays as it is and says so", async () => {
    const { page, renewal } = openPage({ build: "new" });
    page.work = true;
    await renewal.saved();
    assert.deepEqual([page.refreshes, page.reloads, page.notices], [0, 0, ["saved-on-old-page"]]);
  });
});

describe("a read brings what the page's own data does not know yet (#768)", () => {
  test("the page is drawn anew when nothing is lost by it", async () => {
    for (const [build, work] of [["old", false], ["old", true], ["new", false]] as const) {
      const { page, renewal } = openPage({ build });
      page.work = work;
      await renewal.foundNewerData();
      assert.deepEqual([page.refreshes, page.notices], [1, []]);
    }
  });

  test("an old page that holds something stays as it is, and says nothing", async () => {
    const { page, renewal } = openPage({ build: "new" });
    page.work = true;
    await renewal.foundNewerData();
    assert.deepEqual([page.refreshes, page.reloads, page.notices], [0, 0, []]);
  });
});
