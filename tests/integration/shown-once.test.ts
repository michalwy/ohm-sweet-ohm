// First, before anything that imports `next/headers`.
import "./isolation/nextRuntime";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { PAGE_BUILD, PAGE_TOO_OLD } from "../../src/lib/pageBuild";
import { createSignUpInvitationAction } from "../../src/server/admin/adminActions";
import { issueApiTokenAction } from "../../src/server/api-tokens/apiTokenActions";
import { auth } from "../../src/server/auth/auth";
import { inviteMemberAction } from "../../src/server/members/memberActions";
import { createApiTestWorkspace, uniqueSuffix } from "./apiFixtures";
import { runInRequest } from "./isolation/requestScope";
import { prisma } from "./ownerPrisma";

/**
 * An answer that is shown only once is never made for a page of another build, which may load again and lose
 * it (#688, ADR 0051). Every such action of the app is here.
 */

/** An instance administrator who also owns a workspace. */
async function signedInOwner() {
  const password = "shown-once-password";
  const email = `shown-once-${uniqueSuffix()}@example.test`;
  const previous = process.env.OSO_AUTH_ALLOW_SIGN_UP;
  process.env.OSO_AUTH_ALLOW_SIGN_UP = "1";

  try {
    const { user } = await auth.api.signUpEmail({ body: { name: "Shown Once", email, password } });
    const signedIn = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
    const { workspace } = await createApiTestWorkspace("shown-once");
    const role = await prisma.role.findFirstOrThrow({ where: { workspaceId: workspace.id, name: "owner" } });

    await prisma.user.update({ where: { id: user.id }, data: { isInstanceAdmin: true } });
    await prisma.workspaceMember.create({
      data: { workspaceId: workspace.id, userId: user.id, roles: { create: [{ roleId: role.id }] } }
    });

    return { userId: user.id, workspace, cookie: (signedIn.headers.get("set-cookie") ?? "").split(";")[0] };
  } finally {
    if (previous === undefined) delete process.env.OSO_AUTH_ALLOW_SIGN_UP;
    else process.env.OSO_AUTH_ALLOW_SIGN_UP = previous;
  }
}

type Owner = Awaited<ReturnType<typeof signedInOwner>>;
type Answer = { ok: true; data: object } | { ok: false; error: string };

const shownOnce: Record<
  string,
  { make: (owner: Owner, pageBuild: string) => Promise<Answer>; made: (owner: Owner) => Promise<number>; value: string }
> = {
  "an API token": {
    make: ({ workspace }, pageBuild) =>
      issueApiTokenAction({ name: "Once", workspaceIds: [workspace.id], access: "read-only", pageBuild }),
    made: ({ userId }) => prisma.apiToken.count({ where: { userId } }),
    value: "value"
  },
  "a sign-up invitation's link": {
    make: (_owner, pageBuild) => createSignUpInvitationAction({ note: "Once", pageBuild }),
    made: ({ userId }) => prisma.signUpInvitation.count({ where: { createdByUserId: userId } }),
    value: "url"
  },
  "a workspace invitation's link": {
    make: ({ workspace }, pageBuild) =>
      inviteMemberAction({ workspaceSlug: workspace.slug, email: "once@example.test", roles: ["reader"], pageBuild }),
    made: ({ workspace }) => prisma.workspaceInvitation.count({ where: { workspaceId: workspace.id } }),
    value: "url"
  }
};

describe("what is shown only once (#688)", () => {
  for (const [name, { make, made, value }] of Object.entries(shownOnce)) {
    test(`${name} is made for a page of this build only`, async () => {
      const owner = await signedInOwner();
      const refused = { ok: false, error: PAGE_TOO_OLD };

      for (const pageBuild of ["another-build", undefined as unknown as string]) {
        assert.deepEqual(await runInRequest(owner.cookie, () => make(owner, pageBuild)), refused);
      }

      assert.equal(await made(owner), 0);

      const answer = await runInRequest(owner.cookie, () => make(owner, PAGE_BUILD));
      assert.ok(answer.ok, JSON.stringify(answer));
      assert.ok((answer.data as Record<string, unknown>)[value]);
      assert.equal(await made(owner), 1);
    });
  }
});
