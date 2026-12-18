import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";

import { TestIssuer, type IssuerPerson } from "./testIssuer";

/**
 * External identity mode (#552, ADR 0045) against the test issuer. The installation is configured
 * before any of the app is loaded, as a process is at its start; every other suite keeps running in
 * local mode in its own process.
 */

const PUBLIC_URL = "http://localhost:3000";
const ACCOUNT_URL = "https://id.example.test/account";
const suffix = randomBytes(4).toString("hex");
const issuer = new TestIssuer({ clientId: `oso-test-${suffix}`, clientSecret: `secret-${suffix}` });

type App = Awaited<ReturnType<typeof loadApp>>;
let app: App;

async function loadApp() {
  const [auth, admission, identity, routes, start, prisma, instanceAdmin, registration, invitations, lifecycle, rest, fixtures, actions] =
    await Promise.all([
      import("../../src/server/auth/auth"),
      import("../../src/server/auth/admission"),
      import("../../src/server/auth/identitySource"),
      import("../../src/app/api/auth/[...all]/route"),
      import("../../src/app/sign-in/start/route"),
      import("../../src/server/db/prisma"),
      import("../../src/server/admin/instanceAdmin"),
      import("../../src/server/auth/registration"),
      import("../../src/server/auth/signUpInvitations"),
      import("../../src/server/workspaces/workspaceLifecycle"),
      import("../../src/server/api/rest"),
      import("./apiFixtures"),
      import("../../src/server/auth/actions")
    ]);

  return {
    ...auth,
    ...admission,
    ...identity,
    authRoute: routes,
    startSignIn: start.GET,
    prisma: prisma.prisma,
    ...instanceAdmin,
    ...registration,
    ...invitations,
    ...lifecycle,
    ...rest,
    ...fixtures,
    ...actions
  };
}

/** The cookies a response sets, as one `cookie` request header added to `jar`. */
function collectCookies(response: Response, jar: Map<string, string>) {
  for (const cookie of response.headers.getSetCookie()) {
    const [pair] = cookie.split(";");
    const index = pair.indexOf("=");
    const name = pair.slice(0, index);
    const value = pair.slice(index + 1);

    if (value === "" || /max-age=0/i.test(cookie)) {
      jar.delete(name);
    } else {
      jar.set(name, value);
    }
  }
}

function cookieHeader(jar: Map<string, string>) {
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}

/**
 * Runs a whole sign-in as a browser would: `/sign-in/start`, the provider's authorization endpoint
 * and the callback. Returns where the callback sends the browser and the cookies it holds then.
 */
async function signIn(person: IssuerPerson | null, next?: string) {
  issuer.person = person;
  const jar = new Map<string, string>();
  const startUrl = `${PUBLIC_URL}/sign-in/start${next ? `?next=${encodeURIComponent(next)}` : ""}`;
  const started = await app.startSignIn(new Request(startUrl));
  collectCookies(started, jar);
  assert.equal(started.status, 302);

  const authorizeUrl = started.headers.get("location")!;
  assert.ok(authorizeUrl.startsWith(`${issuer.issuer}/authorize?`), `starts at the provider: ${authorizeUrl}`);

  const authorized = await fetch(authorizeUrl, { redirect: "manual" });
  const callbackUrl = authorized.headers.get("location")!;
  assert.ok(callbackUrl.startsWith(`${PUBLIC_URL}/api/auth/callback/oidc?`), `returns to the callback: ${callbackUrl}`);

  const callback = await app.authRoute.GET(new Request(callbackUrl, { headers: { cookie: cookieHeader(jar) } }));
  collectCookies(callback, jar);

  return { status: callback.status, location: callback.headers.get("location") ?? "", jar };
}

async function sessionOf(jar: Map<string, string>) {
  return app.auth.api.getSession({ headers: new Headers({ cookie: cookieHeader(jar) }) });
}

function person(label: string, overrides: Partial<IssuerPerson> = {}): IssuerPerson {
  return {
    sub: `sub-${label}-${suffix}`,
    email: `${label}-${suffix}@example.test`,
    email_verified: true,
    name: `Person ${label}`,
    ...overrides
  };
}

/** An account row of external mode for `who`, a member of a fresh workspace. */
async function createMember(who: IssuerPerson, label: string) {
  const { workspace, owner } = await app.createApiTestWorkspace(`ext-${label}`);
  await app.prisma.user.update({ where: { id: owner.id }, data: { email: who.email!, name: who.name ?? null } });
  await app.prisma.account.create({
    data: {
      userId: owner.id,
      providerId: app.EXTERNAL_PROVIDER_ID,
      accountId: app.externalAccountKey(issuer.issuer, who.sub)
    }
  });

  return { workspace, user: owner };
}

async function rowCount(who: IssuerPerson) {
  const [users, accounts] = await Promise.all([
    app.prisma.user.count({ where: { email: who.email } }),
    app.prisma.account.count({
      where: { providerId: app.EXTERNAL_PROVIDER_ID, accountId: app.externalAccountKey(issuer.issuer, who.sub) }
    })
  ]);

  return users + accounts;
}

/** The refusal page and its reason, whichever of the two checks of the admission rule refused. */
function refusal(location: string) {
  const url = new URL(location, PUBLIC_URL);
  return url.pathname === "/sign-in/refused" ? url.searchParams.get("error") : `not refused: ${location}`;
}

/** Whether the callback ended on the refusal page with a technical failure, not a refusal. */
function endedAsFailure(location: string) {
  const url = new URL(location, PUBLIC_URL);
  const error = url.searchParams.get("error") ?? "";
  return url.pathname === "/sign-in/refused" && error !== "" && !error.startsWith("oso_");
}

before(async () => {
  // The provider is down when the process starts, so the library's one read of its discovery
  // document fails; sign-in must recover once it is back (ADR 0045 § 5).
  await issuer.start();
  const issuerPort = Number(new URL(issuer.issuer).port);
  await issuer.stop();

  process.env.OSO_IDENTITY_SOURCE = "external";
  process.env.OSO_OIDC_ISSUER = `http://127.0.0.1:${issuerPort}`;
  process.env.OSO_OIDC_CLIENT_ID = issuer.clientId;
  process.env.OSO_OIDC_CLIENT_SECRET = issuer.clientSecret;
  process.env.OSO_OIDC_ACCOUNT_URL = ACCOUNT_URL;
  process.env.BETTER_AUTH_URL = PUBLIC_URL;

  app = await loadApp();
  const context = await app.auth.$context;
  assert.equal(
    context.socialProviders.some(({ id }) => id === "oidc"),
    false,
    "the provider was not reachable when the process started"
  );

  await issuer.start(issuerPort);
});

after(async () => {
  await issuer.stop();
});

describe("external identity mode (#552, ADR 0045)", () => {
  test("sign-in recovers by itself once the provider answers again", async () => {
    assert.equal(await app.ensureExternalProvider(), true);
    const context = await app.auth.$context;
    assert.equal(context.socialProviders.filter(({ id }) => id === "oidc").length, 1);
  });

  test("a person with a membership signs in and reaches their workspace, and comes back to the page asked for", async () => {
    const member = person("member");
    const { workspace, user } = await createMember(member, "member");

    const result = await signIn(member, `/w/${workspace.slug}/parts?view=all`);

    assert.equal(result.status, 302);
    assert.equal(result.location, `/w/${workspace.slug}/parts?view=all`);
    const session = await sessionOf(result.jar);
    assert.equal(session?.user.id, user.id);

    const membership = await app.prisma.workspaceMember.findFirst({
      where: { userId: user.id, workspace: { slug: workspace.slug } }
    });
    assert.ok(membership, "the signed-in person is a member of the workspace");
  });

  test("a session lasts 24 hours from sign-in", async () => {
    const member = person("session");
    await createMember(member, "session");

    const result = await signIn(member);
    const session = await sessionOf(result.jar);
    assert.ok(session);
    const lifetime = new Date(session.session.expiresAt).getTime() - new Date(session.session.createdAt).getTime();
    assert.ok(Math.abs(lifetime - 24 * 60 * 60 * 1000) < 60_000, `lifetime ${lifetime} ms`);
  });

  test("a person without any ground for admission is refused and has no account row afterwards", async () => {
    const stranger = person("stranger");

    const result = await signIn(stranger);

    assert.equal(result.status, 302);
    assert.equal(refusal(result.location), "oso_no_access");
    assert.equal(await sessionOf(result.jar), null);
    assert.equal(await rowCount(stranger), 0);
  });

  test("an account row without a membership is refused at its next sign-in, and kept", async () => {
    const former = person("former");
    const { workspace, user } = await createMember(former, "former");
    await app.prisma.workspaceMember.deleteMany({ where: { userId: user.id, workspaceId: workspace.id } });

    const result = await signIn(former);

    assert.equal(refusal(result.location), "oso_no_access");
    assert.ok(await app.prisma.user.findUnique({ where: { id: user.id } }));
  });

  test("an email the provider does not report as verified is refused, whatever the memberships", async () => {
    const unverified = person("unverified");
    await createMember(unverified, "unverified");

    const result = await signIn({ ...unverified, email_verified: false });

    assert.equal(refusal(result.location), "oso_email_not_verified");
    assert.equal(await sessionOf(result.jar), null);
  });

  test("a deleted account is refused whatever its grounds", async () => {
    const deleted = person("deleted");
    const { user } = await createMember(deleted, "deleted");
    await app.prisma.user.update({ where: { id: user.id }, data: { deletedAt: new Date() } });

    const result = await signIn(deleted);

    assert.equal(refusal(result.location), "oso_no_access");
    assert.equal(await sessionOf(result.jar), null);
  });

  test("a second sign-in finds the same row, and a changed email or name at the provider shows up", async () => {
    const original = person("returning");
    const { user } = await createMember(original, "returning");

    const first = await signIn(original);
    assert.equal((await sessionOf(first.jar))?.user.id, user.id);

    const changed = { ...original, email: `RENAMED-${suffix}@Example.test`, name: "Renamed Person" };
    const second = await signIn(changed);
    const session = await sessionOf(second.jar);

    assert.equal(session?.user.id, user.id);
    const row = await app.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.equal(row.email, `renamed-${suffix}@example.test`);
    assert.equal(row.name, "Renamed Person");
    assert.equal(
      await app.prisma.account.count({ where: { userId: user.id, providerId: app.EXTERNAL_PROVIDER_ID } }),
      1
    );
  });

  test("a row is never found by email: an address held by a stale row is taken from it", async () => {
    const previousHolder = person("stale-a");
    const { user: stale } = await createMember(previousHolder, "stale-a");
    const newHolder = person("stale-b", { email: previousHolder.email });
    const { user: current } = await createMember({ ...newHolder, email: `placeholder-${suffix}@example.test` }, "stale-b");

    const result = await signIn(newHolder);

    assert.equal((await sessionOf(result.jar))?.user.id, current.id, "the arriving person's own row, not the stale one");
    const staleRow = await app.prisma.user.findUniqueOrThrow({ where: { id: stale.id } });
    assert.equal(staleRow.email, app.stalePlaceholderEmail(stale.id));
    assert.equal(staleRow.emailVerified, false);
    assert.equal((await app.prisma.user.findUniqueOrThrow({ where: { id: current.id } })).email, previousHolder.email);
  });

  test("a refused person's arrival does not take an address from anyone", async () => {
    const holder = person("kept");
    const { user } = await createMember(holder, "kept");
    const stranger = person("kept-stranger", { email: holder.email });

    const result = await signIn(stranger);

    assert.equal(refusal(result.location), "oso_no_access");
    assert.equal((await app.prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email, holder.email);
  });

  test("an ID token that does not verify signs nobody in and writes nothing", async () => {
    const forged = person("forged");
    issuer.signWithUnpublishedKey = true;

    try {
      const result = await signIn(forged);
      assert.ok(endedAsFailure(result.location), result.location);
      assert.equal(await rowCount(forged), 0);
    } finally {
      issuer.signWithUnpublishedKey = false;
    }

    const member = person("nonce");
    await createMember(member, "nonce");
    issuer.nonceOverride = "not-the-nonce-of-this-request";

    try {
      const result = await signIn(member);
      assert.ok(endedAsFailure(result.location), result.location);
      assert.equal(await sessionOf(result.jar), null);
    } finally {
      issuer.nonceOverride = null;
    }
  });

  test("a return address outside this installation is dropped", async () => {
    const member = person("return");
    await createMember(member, "return");

    const result = await signIn(member, "https://elsewhere.example.test/steal");

    assert.equal(result.location, "/");
  });

  test("sign-out ends the session and signs out at the provider with the ID token as the hint", async () => {
    const member = person("signout");
    await createMember(member, "signout");
    const { jar } = await signIn(member);
    const headers = new Headers({ cookie: cookieHeader(jar) });

    const result = await app.auth.api.signOut({ body: { callbackURL: "/signed-out" }, headers });

    assert.equal(await sessionOf(jar), null);
    const url = new URL(result.url!);
    assert.equal(`${url.origin}${url.pathname}`, `${issuer.issuer}/logout`);
    assert.ok(url.searchParams.get("id_token_hint"));
    assert.equal(url.searchParams.get("post_logout_redirect_uri"), `${PUBLIC_URL}/signed-out`);
    assert.equal(await app.externalEndSessionUrl().then((value) => value?.startsWith(`${issuer.issuer}/logout?`)), true);
  });

  test("the library's password, registration and account endpoints are not served", async () => {
    for (const path of [
      "/sign-in/email",
      "/sign-up/email",
      "/sign-in/social",
      "/request-password-reset",
      "/change-password",
      "/change-email",
      "/update-user",
      "/delete-user",
      "/link-social",
      "/unlink-account"
    ]) {
      const response = await app.authRoute.POST(
        new Request(`${PUBLIC_URL}/api/auth${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: PUBLIC_URL },
          body: JSON.stringify({ email: `x-${suffix}@example.test`, password: "correct-horse-battery", name: "X" })
        })
      );
      assert.equal(response.status, 404, path);
    }
  });

  test("passwords and registration refuse server-side too", async () => {
    const email = `local-${suffix}@example.test`;

    await assert.rejects(() =>
      app.auth.api.signUpEmail({ body: { name: "Local", email, password: "correct-horse-battery" } })
    );
    await assert.rejects(() => app.auth.api.signInEmail({ body: { email, password: "correct-horse-battery" } }));

    const form = new FormData();
    form.set("name", "Local");
    form.set("email", email);
    form.set("password", "correct-horse-battery");
    await assert.rejects(() => app.signUpWithPassword(form), /NEXT_REDIRECT/);
    await assert.rejects(() => app.signInWithPassword(form), /NEXT_REDIRECT/);

    assert.equal(await app.prisma.user.count({ where: { email } }), 0);
    assert.equal(await app.canCreateAccount(), false);
    assert.equal(await app.claimSignUpInvitation("any-token"), null);
    assert.equal(await app.isSignUpInvitationUsable("any-token"), false);
    await assert.rejects(() => app.createSignUpInvitation("someone", null), /sign-up-invitations-unavailable/);
  });

  test("nobody administers the instance from inside the app", async () => {
    const flagged = person("admin");
    const { user } = await createMember(flagged, "admin");
    await app.prisma.user.update({ where: { id: user.id }, data: { isInstanceAdmin: true } });
    const oldest = await app.prisma.user.findFirstOrThrow({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

    assert.equal(await app.isInstanceAdmin(user.id), false);
    assert.equal(await app.isInstanceAdmin(oldest.id), false);
    assert.equal((await app.getInstanceAdminChecker())(user.id), false);
  });

  test("a workspace is not created without the provider's grant", async () => {
    const { user } = await createMember(person("creator"), "creator");

    await assert.rejects(
      () => app.createWorkspaceWithPreset({ userId: user.id, name: "Bench", primaryCurrency: "EUR", preset: "empty" }),
      /workspace-grant-required/
    );
  });

  test("the REST API and MCP accept none of the app's own tokens", async () => {
    const { workspace, user } = await createMember(person("token"), "token");
    const { value } = await app.createTestToken(user.id, workspace.id, { access: "read-write" });

    const request = new Request(`${PUBLIC_URL}/api/v1/me`, { headers: app.bearer(value) });
    assert.equal(await app.authenticateApiRequest(request), null);
  });
});

describe("the admission rule's grounds (ADR 0045 § 4)", () => {
  const arrival = (who: IssuerPerson) => ({
    issuer: issuer.issuer,
    subject: who.sub,
    email: who.email ?? null,
    emailVerified: who.email_verified === true,
    requestHeaders: null
  });

  test("an invitation or a grant admits a person without a row; without either they are refused", async () => {
    const newcomer = arrival(person("newcomer"));

    assert.deepEqual(await app.checkAdmission(newcomer), { admitted: false, reason: "no-access" });
    assert.deepEqual(
      await app.checkAdmission(newcomer, { hasPendingInvitation: async () => true, hasValidGrant: async () => false }),
      { admitted: true, ground: "invitation" }
    );
    assert.deepEqual(
      await app.checkAdmission(newcomer, { hasPendingInvitation: async () => false, hasValidGrant: async () => true }),
      { admitted: true, ground: "grant" }
    );
  });

  test("the grounds are not asked for an unverified email or a deleted row", async () => {
    const asked: string[] = [];
    const grounds = {
      hasPendingInvitation: async () => (asked.push("invitation"), true),
      hasValidGrant: async () => (asked.push("grant"), true)
    };
    const deleted = person("grounds-deleted");
    const { user } = await createMember(deleted, "grounds-deleted");
    await app.prisma.user.update({ where: { id: user.id }, data: { deletedAt: new Date() } });

    assert.deepEqual(await app.checkAdmission({ ...arrival(person("grounds-unverified")), emailVerified: false }, grounds), {
      admitted: false,
      reason: "email-not-verified"
    });
    assert.deepEqual(await app.checkAdmission(arrival(deleted), grounds), { admitted: false, reason: "no-access" });
    assert.deepEqual(asked, []);
  });

  test("the default grounds admit nobody until invitations and grants exist", async () => {
    assert.equal(await app.defaultAdmissionGrounds.hasPendingInvitation(arrival(person("default"))), false);
    assert.equal(await app.defaultAdmissionGrounds.hasValidGrant(arrival(person("default"))), false);
  });
});
