import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test, type TestContext } from "node:test";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { GET as authorizationServerGet } from "../../src/app/.well-known/oauth-authorization-server/route";
import { POST as mcpPost } from "../../src/app/api/mcp/route";
import { POST as registerPost } from "../../src/app/api/oauth/register/route";
import { POST as revokePost } from "../../src/app/api/oauth/revoke/route";
import { POST as tokenPost } from "../../src/app/api/oauth/token/route";
import { prisma } from "../../src/server/db/prisma";
import {
  clientMetadataNetwork,
  type ClientMetadataResponse,
  type ResolvedAddress
} from "../../src/server/oauth/clientMetadataFetch";
import {
  decideAuthorization,
  getOAuthBaseUrl,
  validateAuthorizationRequest,
  type AuthorizationParams
} from "../../src/server/oauth/oauthServer";
import { oauthUrls, pkceS256Challenge } from "../../src/server/oauth/oauthValues";
import { bearer, createApiTestWorkspace } from "./apiFixtures";

/**
 * Client ID Metadata Documents (#358). The network is stood in for (`clientMetadataNetwork`): the
 * address lookup answers what each test needs, and the GET serves the document, so the guard in
 * front of the network is what is tested. A public address here is never contacted.
 */

const base = getOAuthBaseUrl();
const urls = oauthUrls(base);
const PUBLIC_ADDRESS: ResolvedAddress = { address: "93.184.215.14", family: 4 };
const LOOPBACK_CALLBACK = "http://127.0.0.1/callback";

function clientIdUrl() {
  return `https://client.example.net/oauth/${randomBytes(8).toString("hex")}.json`;
}

function metadata(clientId: string, extra: Record<string, unknown> = {}) {
  return {
    client_id: clientId,
    client_name: "Example client",
    redirect_uris: ["https://client.example.net/callback", LOOPBACK_CALLBACK, "http://localhost/callback"],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    ...extra
  };
}

function respond(status: number, body: string | Uint8Array[], headers: Record<string, string> = {}): ClientMetadataResponse {
  const chunks = typeof body === "string" ? [Buffer.from(body)] : body;

  return {
    status,
    headers,
    body: (async function* () {
      yield* chunks;
    })()
  };
}

type Served = { lookups: string[]; gets: string[] };

/** Stands in for the network: `address` for every lookup, and `serve` for every GET. */
function network(
  t: TestContext,
  serve: (url: URL) => ClientMetadataResponse | Promise<ClientMetadataResponse>,
  addresses: ResolvedAddress[] = [PUBLIC_ADDRESS]
): Served {
  const served: Served = { lookups: [], gets: [] };

  t.mock.method(clientMetadataNetwork, "lookup", async (hostname: string) => {
    served.lookups.push(hostname);
    return addresses;
  });
  t.mock.method(clientMetadataNetwork, "get", async (url: URL, target: ResolvedAddress) => {
    assert.deepEqual(target, addresses[0], "the GET goes to the address that was checked");
    served.gets.push(url.href);
    return serve(url);
  });

  return served;
}

/** Serves each URL its own valid document. */
function serveDocuments(t: TestContext, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return network(t, (url) => respond(200, JSON.stringify(metadata(url.href, extra)), { "content-type": "application/json", ...headers }));
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: pkceS256Challenge(verifier) };
}

function authorizationParams(clientId: string, challenge: string, extra: AuthorizationParams = {}) {
  return {
    response_type: "code",
    client_id: clientId,
    redirect_uri: "http://127.0.0.1:49152/callback",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "state-358",
    scope: "mcp",
    resource: urls.resource,
    ...extra
  } satisfies AuthorizationParams;
}

async function token(form: Record<string, string>, headers: Record<string, string> = {}) {
  const response = await tokenPost(
    new Request(urls.tokenEndpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(form).toString()
    })
  );

  return { status: response.status, body: (await response.json()) as Record<string, string> };
}

async function whoami(accessToken: string) {
  const transport = new StreamableHTTPClientTransport(new URL(urls.resource), {
    requestInit: { headers: bearer(accessToken) },
    fetch: async (input, init) => mcpPost(new Request(input, init))
  });
  const client = new Client({ name: "oso-cimd-test", version: "1.0.0" });

  await client.connect(transport);

  try {
    return (await client.callTool({ name: "whoami", arguments: {} })) as {
      isError?: boolean;
      structuredContent?: { user?: { id?: string } };
    };
  } finally {
    await client.close();
  }
}

async function shown(clientId: string, extra: AuthorizationParams = {}) {
  const result = await validateAuthorizationRequest(authorizationParams(clientId, pkce().challenge, extra));

  assert.ok(!result.ok && "show" in result, JSON.stringify(result));

  return result.show;
}

describe("Remote MCP connector: Client ID Metadata Documents (#358)", () => {
  test("the authorization server advertises metadata documents and public clients", async () => {
    const server = await authorizationServerGet().json();

    assert.equal(server.client_id_metadata_document_supported, true);
    assert.ok(server.token_endpoint_auth_methods_supported.includes("none"));
    assert.equal(server.registration_endpoint, urls.registrationEndpoint, "registration stays");
  });

  test("a document client completes authorization, token exchange, MCP and refresh; nothing is stored before approval", async (t) => {
    const served = serveDocuments(t);
    const { workspace, owner } = await createApiTestWorkspace("cimd-flow");
    const clientId = clientIdUrl();
    const { verifier, challenge } = pkce();
    const params = authorizationParams(clientId, challenge);

    const validated = await validateAuthorizationRequest(params);

    assert.ok(validated.ok, JSON.stringify(validated));
    assert.equal(validated.request.client.id, null);
    assert.equal(validated.request.client.name, "Example client");
    assert.deepEqual(validated.request.client.metadataDocument?.host, "client.example.net");
    assert.equal(validated.request.redirectUri, "http://127.0.0.1:49152/callback");
    assert.deepEqual(served.lookups, ["client.example.net"]);
    assert.deepEqual(served.gets, [clientId]);
    assert.equal(await prisma.oAuthClient.count({ where: { clientId } }), 0, "nothing written before approval");

    const decided = await decideAuthorization(owner.id, params, {
      approve: true,
      workspaces: [workspace.id],
      access: "read-only"
    });

    assert.ok(decided.ok, JSON.stringify(decided));

    const redirect = new URL(decided.redirect);

    assert.equal(`${redirect.origin}${redirect.pathname}`, "http://127.0.0.1:49152/callback");
    assert.equal(redirect.searchParams.get("state"), "state-358");
    assert.equal(redirect.searchParams.get("iss"), urls.issuer);
    assert.equal(served.gets.length, 1, "the approval reused the cached document");

    const stored = await prisma.oAuthClient.findUniqueOrThrow({ where: { clientId } });

    assert.equal(stored.tokenEndpointAuthMethod, "none");
    assert.equal(stored.clientSecretHash, null);
    assert.equal(stored.name, "Example client");

    // The token request names the exact redirect_uri of the authorization request, port included.
    const portless = await token({
      grant_type: "authorization_code",
      code: redirect.searchParams.get("code") ?? "",
      redirect_uri: LOOPBACK_CALLBACK,
      client_id: clientId,
      code_verifier: verifier
    });
    assert.equal(portless.body.error, "invalid_grant");

    const second = await decideAuthorization(owner.id, authorizationParams(clientId, challenge), {
      approve: true,
      workspaces: [workspace.id],
      access: "read-only"
    });
    assert.ok(second.ok);
    assert.equal(await prisma.oAuthClient.count({ where: { clientId } }), 1, "approving again keeps one client");

    const withSecret = await token({
      grant_type: "authorization_code",
      code: new URL(second.redirect).searchParams.get("code") ?? "",
      redirect_uri: "http://127.0.0.1:49152/callback",
      client_id: clientId,
      client_secret: "osocs_guess",
      code_verifier: verifier
    });
    assert.equal(withSecret.status, 401, "a public client that sends a secret is refused");
    assert.equal(withSecret.body.error, "invalid_client");

    const third = await decideAuthorization(owner.id, authorizationParams(clientId, challenge), {
      approve: true,
      workspaces: [workspace.id],
      access: "read-only"
    });
    assert.ok(third.ok);

    const issued = await token({
      grant_type: "authorization_code",
      code: new URL(third.redirect).searchParams.get("code") ?? "",
      redirect_uri: "http://127.0.0.1:49152/callback",
      client_id: clientId,
      code_verifier: verifier,
      resource: urls.resource
    });

    assert.equal(issued.status, 200, JSON.stringify(issued.body));
    assert.match(issued.body.access_token, /^osoat_/);
    assert.match(issued.body.refresh_token, /^osort_/);

    const me = await whoami(issued.body.access_token);

    assert.ok(!me.isError, JSON.stringify(me));
    assert.equal(me.structuredContent?.user?.id, owner.id);

    const refreshed = await token({
      grant_type: "refresh_token",
      refresh_token: issued.body.refresh_token,
      client_id: clientId
    });

    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.notEqual(refreshed.body.refresh_token, issued.body.refresh_token);

    const replayed = await token({
      grant_type: "refresh_token",
      refresh_token: issued.body.refresh_token,
      client_id: clientId
    });
    assert.equal(replayed.body.error, "invalid_grant", "refresh tokens rotate");

    const revoked = await revokePost(
      new Request(urls.revocationEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: refreshed.body.refresh_token, client_id: clientId }).toString()
      })
    );
    assert.equal(revoked.status, 200);

    const afterRevoke = await token({
      grant_type: "refresh_token",
      refresh_token: refreshed.body.refresh_token,
      client_id: clientId
    });
    assert.equal(afterRevoke.body.error, "invalid_grant");
    assert.equal(served.gets.length, 1, "the token and revocation endpoints do not fetch the document");
  });

  test("a document whose client_id is not its own URL is refused", async (t) => {
    network(t, () => respond(200, JSON.stringify(metadata("https://other.example.net/oauth/client.json"))));

    assert.equal(await shown(clientIdUrl()), "client-metadata-invalid");
  });

  test("an unreachable document is refused, and so is any answer but 200", async (t) => {
    const clientId = clientIdUrl();
    let answer: () => ClientMetadataResponse = () => {
      throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    };

    network(t, () => answer());
    assert.equal(await shown(clientId), "client-metadata-unreachable");

    answer = () => respond(404, "Not found");
    assert.equal(await shown(clientId), "client-metadata-unreachable");

    answer = () => respond(302, "", { location: "https://client.example.net/elsewhere.json" });
    assert.equal(await shown(clientId), "client-metadata-unreachable", "redirects are not followed");
  });

  test("a host that does not resolve is unreachable", async (t) => {
    t.mock.method(clientMetadataNetwork, "lookup", async () => {
      throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    });

    assert.equal(await shown(clientIdUrl()), "client-metadata-unreachable");
  });

  test("an oversized document is refused without reading it all", async (t) => {
    const clientId = clientIdUrl();
    let chunksRead = 0;
    const chunk = Buffer.alloc(1024, " ");

    network(t, (url) => ({
      status: 200,
      headers: { "content-type": "application/json" },
      body: (async function* () {
        yield Buffer.from(JSON.stringify(metadata(url.href)).slice(0, -1));

        for (let index = 0; index < 1000; index += 1) {
          chunksRead += 1;
          yield chunk;
        }

        yield Buffer.from("}");
      })()
    }));

    assert.equal(await shown(clientId), "client-metadata-invalid");
    assert.ok(chunksRead < 10, `stopped after ${chunksRead} chunks`);

    t.mock.restoreAll();
    network(t, () => respond(200, "{}", { "content-length": "100000" }));
    assert.equal(await shown(clientIdUrl()), "client-metadata-invalid", "a declared length over the limit");
  });

  test("an address the app must not fetch is refused before any request", async (t) => {
    for (const address of ["127.0.0.1", "10.0.0.7", "169.254.169.254", "::1", "fd00::1"]) {
      const served = network(t, () => respond(200, "{}"), [{ address, family: address.includes(":") ? 6 : 4 }]);

      assert.equal(await shown(clientIdUrl()), "client-metadata-forbidden", address);
      assert.equal(served.gets.length, 0, address);
      t.mock.restoreAll();
    }

    // One private answer among public ones is enough to refuse.
    const mixed = network(t, () => respond(200, "{}"), [PUBLIC_ADDRESS, { address: "192.168.1.20", family: 4 }]);

    assert.equal(await shown(clientIdUrl()), "client-metadata-forbidden");
    assert.equal(mixed.gets.length, 0);
    t.mock.restoreAll();

    // Not a client identifier URL at all: refused before the lookup.
    const unparsed = network(t, () => respond(200, "{}"));

    for (const clientId of [
      "http://client.example.net/oauth/client.json",
      "https://127.0.0.1/oauth/client.json",
      "https://[::1]/oauth/client.json",
      "https://client.example.net/",
      `${base}/oauth/client.json`
    ]) {
      assert.equal(await shown(clientId), "client-metadata-forbidden", clientId);
    }

    assert.equal(unparsed.gets.length, 0);
    assert.deepEqual(unparsed.lookups, [], "an IP address in the URL is checked as it is, without a lookup");
  });

  test("a document with a shared secret or no usable return address is refused", async (t) => {
    serveDocuments(t, { token_endpoint_auth_method: "client_secret_basic" });
    assert.equal(await shown(clientIdUrl()), "client-metadata-invalid");
    t.mock.restoreAll();

    serveDocuments(t, { client_secret: "public-is-not-secret" });
    assert.equal(await shown(clientIdUrl()), "client-metadata-invalid");
    t.mock.restoreAll();

    serveDocuments(t, { redirect_uris: ["myapp://callback"] });
    assert.equal(await shown(clientIdUrl()), "client-metadata-invalid");
    t.mock.restoreAll();

    network(t, () => respond(200, "<html>not json</html>"));
    assert.equal(await shown(clientIdUrl()), "client-metadata-invalid");
  });

  test("loopback redirects match on any port; any other difference is refused", async (t) => {
    serveDocuments(t);
    const clientId = clientIdUrl();

    for (const accepted of [
      "http://localhost:3118/callback",
      "http://localhost/callback",
      "http://127.0.0.1:1/callback",
      "https://client.example.net/callback"
    ]) {
      const result = await validateAuthorizationRequest(
        authorizationParams(clientId, pkce().challenge, { redirect_uri: accepted })
      );

      assert.ok(result.ok, `${accepted}: ${JSON.stringify(result)}`);
      assert.equal(result.request.redirectUri, accepted);
    }

    for (const refused of [
      "https://client.example.net/callback/other",
      "https://client.example.net:8443/callback",
      "https://evil.example/callback",
      "http://localhost:3118/other",
      "http://[::1]:3118/callback"
    ]) {
      assert.equal(await shown(clientId, { redirect_uri: refused }), "invalid-redirect-uri", refused);
    }

    // A registered client's loopback address matches on any port too.
    const registered = await registerPost(
      new Request(urls.registrationEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          redirect_uris: ["http://localhost:6274/oauth/callback"],
          token_endpoint_auth_method: "none"
        })
      })
    );
    const { client_id: registeredId } = (await registered.json()) as { client_id: string };
    const otherPort = await validateAuthorizationRequest(
      authorizationParams(registeredId, pkce().challenge, { redirect_uri: "http://localhost:33418/oauth/callback" })
    );

    assert.ok(otherPort.ok, JSON.stringify(otherPort));
    assert.equal(
      await shown(registeredId, { redirect_uri: "https://localhost:33418/oauth/callback" }),
      "invalid-redirect-uri"
    );
  });

  test("a valid document is reused while its Cache-Control allows, and fetched again otherwise", async (t) => {
    const cachedId = clientIdUrl();
    const served = serveDocuments(t, {}, { "cache-control": "max-age=600" });

    assert.ok((await validateAuthorizationRequest(authorizationParams(cachedId, pkce().challenge))).ok);
    assert.ok((await validateAuthorizationRequest(authorizationParams(cachedId, pkce().challenge))).ok);
    assert.equal(served.gets.length, 1);
    t.mock.restoreAll();

    const uncachedId = clientIdUrl();
    const uncached = serveDocuments(t, {}, { "cache-control": "no-store" });

    assert.ok((await validateAuthorizationRequest(authorizationParams(uncachedId, pkce().challenge))).ok);
    assert.ok((await validateAuthorizationRequest(authorizationParams(uncachedId, pkce().challenge))).ok);
    assert.equal(uncached.gets.length, 2);
    t.mock.restoreAll();

    // An invalid answer is never cached: the next request fetches again.
    const flakyId = clientIdUrl();
    let valid = false;
    const flaky = network(t, (url) =>
      valid ? respond(200, JSON.stringify(metadata(url.href))) : respond(200, JSON.stringify(metadata("https://x.example/a")))
    );

    assert.equal(await shown(flakyId), "client-metadata-invalid");
    valid = true;
    assert.ok((await validateAuthorizationRequest(authorizationParams(flakyId, pkce().challenge))).ok);
    assert.equal(flaky.gets.length, 2);
  });
});
