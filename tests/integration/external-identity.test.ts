import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";

import { NextRequest } from "next/server";

import { TestIssuer, type GrantOptions, type IssuerPerson } from "./testIssuer";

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
  const [auth, admission, identity, routes, start, prisma, instanceAdmin, registration, invitations, lifecycle, rest, fixtures, actions, granted, grantChecks, proxy, execute, workspaceApi, actor, workspacesRoute] =
    await Promise.all([
      import("../../src/server/auth/auth"),
      import("../../src/server/auth/admission"),
      import("../../src/server/auth/identitySource"),
      import("../../src/app/api/auth/[...all]/route"),
      import("../../src/app/sign-in/start/route"),
      import("./ownerPrisma"),
      import("../../src/server/admin/instanceAdmin"),
      import("../../src/server/auth/registration"),
      import("../../src/server/auth/signUpInvitations"),
      import("../../src/server/workspaces/workspaceLifecycle"),
      import("../../src/server/api/rest"),
      import("./apiFixtures"),
      import("../../src/server/auth/actions"),
      import("../../src/server/workspaces/grantedWorkspace"),
      import("../../src/server/auth/workspaceGrant"),
      import("../../src/proxy"),
      import("../../src/server/api/execute"),
      import("../../src/server/workspaces/workspaceApi"),
      import("../../src/server/access-control/actor"),
      import("../../src/app/api/v1/workspaces/route")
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
    ...actions,
    ...granted,
    ...grantChecks,
    proxy: proxy.proxy,
    ...execute,
    ...workspaceApi,
    ...actor,
    workspacesRoute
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
async function signIn(person: IssuerPerson | null, next?: string, cookies: Record<string, string> = {}) {
  issuer.person = person;
  const jar = new Map<string, string>(Object.entries(cookies));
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

  test("the default grounds admit nobody who presents neither an invitation nor a grant", async () => {
    assert.equal(await app.defaultAdmissionGrounds.hasPendingInvitation(arrival(person("default"))), false);
    assert.equal(await app.defaultAdmissionGrounds.hasValidGrant(arrival(person("default"))), false);
  });
});

describe("creating a workspace from the provider's grant (#553, ADR 0045 § 6)", () => {
  const GRANT_COOKIE = "oso_workspace_grant";
  const slugFor = (label: string) => `granted-${label}-${suffix}`;
  const grantFor = (who: IssuerPerson, slug: string, options?: GrantOptions) => issuer.signGrant(who, slug, options);

  async function workspaceCount(slug: string) {
    return app.prisma.workspace.count({ where: { slug } });
  }

  async function create(userId: string, grant: string, name = "Bench from the form") {
    return app.createGrantedWorkspace({ userId, grant, name, primaryCurrency: "EUR", preset: "empty" });
  }

  test("a person with no account row arrives with a grant, is let in, and creates the workspace under the granted slug", async () => {
    const newcomer = person("grant-newcomer");
    const slug = slugFor("newcomer");
    const grant = await grantFor(newcomer, slug, { claims: { oso_workspace_name: "Granted bench" } });

    const result = await signIn(newcomer, "/workspaces/new", { [GRANT_COOKIE]: grant });

    assert.equal(result.status, 302);
    assert.equal(result.location, "/workspaces/new");
    const session = await sessionOf(result.jar);
    assert.ok(session, "the grant admitted the person");
    assert.equal(await app.providerSubjectOf(session.user.id), newcomer.sub);

    const workspace = await app.createGrantedWorkspace({
      userId: session.user.id,
      grant,
      name: "Not the granted name",
      primaryCurrency: "USD",
      preset: "starter-dictionaries"
    });

    assert.equal(workspace.slug, slug);
    assert.equal(workspace.name, "Granted bench", "a name the grant fixes wins over the form");
    assert.equal(workspace.primaryCurrency, "USD");
    const membership = await app.prisma.workspaceMember.findFirstOrThrow({
      where: { userId: session.user.id, workspaceId: workspace.id },
      select: { roles: { select: { role: { select: { name: true } } } } }
    });
    assert.deepEqual(membership.roles.map(({ role }) => role.name), ["owner"]);
    assert.ok(await app.prisma.role.count({ where: { workspaceId: workspace.id } }) > 1, "the default roles exist");
    assert.ok(await app.prisma.partCategory.count({ where: { workspaceId: workspace.id } }) > 0, "the starting data is filled in");
    assert.ok(await app.prisma.spentWorkspaceGrant.findFirst({ where: { expiresAt: { gt: new Date() } } }));

    const again = await signIn(newcomer);
    assert.equal((await sessionOf(again.jar))?.user.id, session.user.id, "the new membership admits the person from now on");
  });

  test("a member with a grant creates a workspace named from the form when the grant names none", async () => {
    const member = person("grant-member");
    const { user } = await createMember(member, "grant-member");
    const slug = slugFor("member");

    const workspace = await create(user.id, await grantFor(member, slug), "  Second bench  ");

    assert.equal(workspace.slug, slug);
    assert.equal(workspace.name, "Second bench");
  });

  test("each refusal creates nothing", async () => {
    const owner = person("grant-refusals");
    const { user } = await createMember(owner, "grant-refusals");
    const someoneElse = person("grant-someone-else");
    const { workspace: existing } = await app.createApiTestWorkspace("taken");

    const cases: Array<[string, () => Promise<string>, string, string]> = [
      ["no grant", async () => "", slugFor("none"), "workspace-grant-required"],
      ["not a token", async () => "not-a-grant", slugFor("garbage"), "workspace-grant-invalid"],
      [
        "past its end",
        () => grantFor(owner, slugFor("expired"), { issuedAt: -700, lifetime: 300 }),
        slugFor("expired"),
        "workspace-grant-expired"
      ],
      [
        "living longer than ten minutes",
        () => grantFor(owner, slugFor("long"), { lifetime: 15 * 60 }),
        slugFor("long"),
        "workspace-grant-invalid"
      ],
      ["for someone else", () => grantFor(someoneElse, slugFor("other")), slugFor("other"), "workspace-grant-other-person"],
      ["of another type", () => grantFor(owner, slugFor("typ"), { typ: "JWT" }), slugFor("typ"), "workspace-grant-invalid"],
      [
        "signed with a key the provider does not publish",
        () => grantFor(owner, slugFor("forged"), { unpublishedKey: true }),
        slugFor("forged"),
        "workspace-grant-invalid"
      ],
      [
        "for another audience",
        () => grantFor(owner, slugFor("aud"), { claims: { aud: "another-client" } }),
        slugFor("aud"),
        "workspace-grant-invalid"
      ],
      [
        "from another issuer",
        () => grantFor(owner, slugFor("iss"), { claims: { iss: "https://elsewhere.example.test" } }),
        slugFor("iss"),
        "workspace-grant-invalid"
      ],
      [
        "without an identifier",
        () => grantFor(owner, slugFor("jti"), { claims: { jti: undefined } }),
        slugFor("jti"),
        "workspace-grant-invalid"
      ],
      ["with a slug of the wrong shape", () => grantFor(owner, "Not_A-Slug"), "Not_A-Slug", "workspace-grant-invalid"],
      ["for a slug already taken here", () => grantFor(owner, existing.slug), existing.slug, "workspace-slug-taken"]
    ];

    for (const [label, makeGrant, slug, code] of cases) {
      const before = await workspaceCount(slug);
      const grant = await makeGrant();
      await assert.rejects(() => create(user.id, grant), new RegExp(`^Error: ${code}$`), label);
      assert.equal(await workspaceCount(slug), before, `${label}: nothing is created`);
    }

    assert.equal(await app.prisma.workspaceMember.count({ where: { userId: user.id } }), 1, "the owner gained no membership");
  });

  test("a grant is used once, even when two copies of the app accept it at the same moment", async () => {
    const member = person("grant-once");
    const { user } = await createMember(member, "grant-once");
    const slug = slugFor("once");
    const grant = await grantFor(member, slug);

    const results = await Promise.allSettled([create(user.id, grant), create(user.id, grant)]);

    assert.equal(results.filter(({ status }) => status === "fulfilled").length, 1);
    const refused = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    assert.match(String(refused?.reason), /workspace-grant-spent/);
    assert.equal(await workspaceCount(slug), 1);

    await assert.rejects(() => create(user.id, grant), /workspace-grant-spent/);
    assert.equal((await app.checkWorkspaceGrantForUser(grant, user.id)).ok, false);
  });

  test("a grant that is not valid is no ground for admission", async () => {
    const stranger = person("grant-stranger");
    const someoneElse = person("grant-stranger-other");

    for (const grant of [
      await grantFor(stranger, slugFor("stranger-expired"), { issuedAt: -700, lifetime: 300 }),
      await grantFor(someoneElse, slugFor("stranger-other")),
      await grantFor(stranger, slugFor("stranger-forged"), { unpublishedKey: true })
    ]) {
      const result = await signIn(stranger, "/workspaces/new", { [GRANT_COOKIE]: grant });

      assert.equal(refusal(result.location), "oso_no_access");
      assert.equal(await sessionOf(result.jar), null);
    }

    const spentFor = person("grant-spent-arrival");
    const { user } = await createMember(spentFor, "grant-spent-arrival");
    const spent = await grantFor(spentFor, slugFor("spent-arrival"));
    await create(user.id, spent);
    assert.equal(
      await app.hasPresentedWorkspaceGrant({
        issuer: issuer.issuer,
        subject: spentFor.sub,
        email: spentFor.email!,
        emailVerified: true,
        requestHeaders: new Headers({ cookie: `${GRANT_COOKIE}=${spent}` })
      }),
      false,
      "a spent grant admits nobody"
    );
    assert.equal(await rowCount(stranger), 0);
  });

  test("the grant arriving in the address is moved into a cookie scripts cannot read, through sign-in when needed", async () => {
    const who = person("grant-proxy");
    const grant = await grantFor(who, slugFor("proxy"));

    const anonymous = app.proxy(new NextRequest(`${PUBLIC_URL}/workspaces/new?grant=${grant}`));
    assert.equal(anonymous.status, 307);
    assert.equal(anonymous.headers.get("location"), `${PUBLIC_URL}/sign-in?next=%2Fworkspaces%2Fnew`);
    const cookie = anonymous.headers.getSetCookie().find((value) => value.startsWith(`${GRANT_COOKIE}=`));
    assert.ok(cookie, "the grant is kept in a cookie");
    assert.ok(cookie.startsWith(`${GRANT_COOKIE}=${grant};`));
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=lax/i);
    assert.match(cookie, /Path=\//);
    const maxAge = Number(/Max-Age=(\d+)/i.exec(cookie)?.[1]);
    assert.ok(maxAge > 0 && maxAge <= 360, `the cookie ends with the grant: ${maxAge}`);

    const signedIn = app.proxy(
      new NextRequest(`${PUBLIC_URL}/workspaces/new?grant=${grant}`, {
        headers: { cookie: "better-auth.session_token=some-session" }
      })
    );
    assert.equal(signedIn.headers.get("location"), `${PUBLIC_URL}/workspaces/new`, "the grant leaves the address bar");
    assert.ok(signedIn.headers.getSetCookie().some((value) => value.startsWith(`${GRANT_COOKIE}=${grant};`)));
  });

  test("without a grant nothing is created over the screen, MCP or the REST API", async () => {
    const member = person("grant-none");
    const { workspace, user } = await createMember(member, "grant-none");
    const before = await app.prisma.workspaceMember.count({ where: { userId: user.id } });

    await assert.rejects(() => create(user.id, ""), /workspace-grant-required/);
    await assert.rejects(
      () => app.createWorkspaceWithPreset({ userId: user.id, name: "Bench", primaryCurrency: "EUR", preset: "empty" }),
      /workspace-grant-required/
    );

    // MCP and the REST API run the same operation: it refuses, with a message that says why.
    const actor = await app.resolveMemberActor({ userId: user.id, workspace: { id: workspace.id } });
    assert.ok(actor);
    const result = await app.executeOperation(actor, app.createWorkspaceImplementation, {
      name: "Bench over the API",
      primaryCurrency: "EUR"
    });
    assert.equal(result.ok, false);
    assert.ok(!result.ok);
    assert.equal(result.error.code, "workspace-grant-required");
    assert.equal(result.status, 400);
    assert.match(result.error.message, /only in the browser/);

    // And no bearer token of the app's own is accepted at all in external mode.
    const { value } = await app.createTestToken(user.id, workspace.id, { access: "read-write" });
    const response = await app.workspacesRoute.POST(
      new Request(`${PUBLIC_URL}/api/v1/workspaces`, {
        method: "POST",
        headers: { ...app.bearer(value), "content-type": "application/json" },
        body: JSON.stringify({ name: "Bench over REST", primaryCurrency: "EUR" })
      })
    );
    assert.equal(response.status, 401);

    assert.equal(await app.prisma.workspaceMember.count({ where: { userId: user.id } }), before);
  });

  test("spent grants are removed once they have ended", async () => {
    const ended = `ended-${suffix}`;
    await app.prisma.spentWorkspaceGrant.create({ data: { jti: ended, expiresAt: new Date(Date.now() - 5 * 60_000) } });

    await app.removeEndedSpentGrants();

    assert.equal(await app.prisma.spentWorkspaceGrant.count({ where: { jti: ended } }), 0);
  });
});

describe("workspace invitations in external mode (#58, ADR 0045 § 4)", () => {
  async function members() {
    const [domain, invitee] = await Promise.all([
      import("../../src/server/members/workspaceMembers"),
      import("../../src/server/members/workspaceInvitations")
    ]);

    return { ...domain, ...invitee };
  }

  async function inviteInto(label: string, email: string, roles: string[]) {
    const owner = person(`${label}-owner`);
    const { workspace, user } = await createMember(owner, label);
    const { inviteWorkspaceMember } = await members();
    const created = await inviteWorkspaceMember({ workspaceId: workspace.id, actingUserId: user.id, email, roles });

    return { workspace, created };
  }

  async function rolesIn(workspaceId: string, userId: string) {
    const member = await app.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: { roles: { select: { role: { select: { name: true } } } } }
    });

    return member ? member.roles.map(({ role }) => role.name).sort() : null;
  }

  test("an invitation has no link, and the person arriving with the invited, verified email is admitted and becomes a member", async () => {
    const invited = person("invited");
    const { workspace, created } = await inviteInto("inv-admit", invited.email!.toUpperCase(), ["editor"]);

    assert.equal(created.url, null, "no link in external mode");
    const stored = await app.prisma.workspaceInvitation.findUniqueOrThrow({ where: { id: created.invitation.id } });
    assert.equal(stored.tokenHash, null);

    const result = await signIn(invited);

    assert.equal(result.status, 302);
    assert.match(refusal(result.location) ?? "", /^not refused/, result.location);
    const session = await sessionOf(result.jar);
    assert.ok(session, "signed in");
    assert.deepEqual(await rolesIn(workspace.id, session.user.id), ["editor"]);
    const accepted = await app.prisma.workspaceInvitation.findUniqueOrThrow({ where: { id: created.invitation.id } });
    assert.equal(accepted.acceptedByUserId, session.user.id);

    // A member now: the next sign-in is admitted on the membership.
    assert.ok(await sessionOf((await signIn(invited)).jar));
  });

  test("a person with another email, or the invited email unverified, is refused and gets no row", async () => {
    const invited = person("inv-only");
    const { workspace } = await inviteInto("inv-other", invited.email!, ["reader"]);
    const other = person("inv-other-person");

    assert.equal(refusal((await signIn(other)).location), "oso_no_access");
    assert.equal(await rowCount(other), 0);
    assert.equal(refusal((await signIn({ ...invited, email_verified: false })).location), "oso_email_not_verified");
    assert.equal(await rowCount(invited), 0);
    assert.equal(await app.prisma.workspaceMember.count({ where: { workspaceId: workspace.id } }), 1);
  });

  test("a cancelled or expired invitation admits nobody", async () => {
    const cancelledPerson = person("inv-cancelled");
    const expiredPerson = person("inv-expired");
    const { workspace, created } = await inviteInto("inv-cancel", cancelledPerson.email!, ["reader"]);
    const { created: expiring } = await inviteInto("inv-expire", expiredPerson.email!, ["reader"]);
    const { cancelWorkspaceInvitation } = await members();
    const owner = await app.prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId: workspace.id } });

    await cancelWorkspaceInvitation({ workspaceId: workspace.id, actingUserId: owner.userId, invitationId: created.invitation.id });
    await app.prisma.workspaceInvitation.update({
      where: { id: expiring.invitation.id },
      data: { expiresAt: new Date(Date.now() - 1000) }
    });

    assert.equal(refusal((await signIn(cancelledPerson)).location), "oso_no_access");
    assert.equal(refusal((await signIn(expiredPerson)).location), "oso_no_access");
    assert.equal((await rowCount(cancelledPerson)) + (await rowCount(expiredPerson)), 0);
  });

  test("a person who is already a member elsewhere accepts or declines a later invitation on the workspace picker", async () => {
    const member = person("inv-member");
    const { user } = await createMember(member, "inv-member");
    const { workspace, created } = await inviteInto("inv-later", member.email!, ["reader"]);

    const result = await signIn(member);
    assert.ok(await sessionOf(result.jar));
    assert.equal(await rolesIn(workspace.id, user.id), null, "not accepted by signing in");

    const { listInvitationsForUser, acceptOwnInvitation, findInvitationByToken } = await members();
    assert.deepEqual(
      (await listInvitationsForUser(user.id)).map((invitation) => invitation.id),
      [created.invitation.id]
    );
    assert.equal(await acceptOwnInvitation(user.id, created.invitation.id), workspace.slug);
    assert.deepEqual(await rolesIn(workspace.id, user.id), ["reader"]);
    assert.equal(await findInvitationByToken("A".repeat(43)), null, "no links in external mode");
  });
});
