import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  CLIENT_METADATA_DEFAULT_CACHE_MS,
  CLIENT_METADATA_MAX_CACHE_MS,
  clientMetadataCacheLifetimeMs,
  isClientIdUrlForm,
  isSpecialUseAddress,
  parseClientIdUrl,
  parseClientMetadataDocument
} from "../../src/server/oauth/clientMetadataValues";
import {
  authorizationServerMetadata,
  isLoopbackRedirectUri,
  redirectUriMatches
} from "../../src/server/oauth/oauthValues";

const base = "https://oso.example.com";
const CLIENT_ID = "https://client.example.net/oauth/metadata.json";

function document(extra: Record<string, unknown> = {}) {
  return {
    client_id: CLIENT_ID,
    client_name: "Example client",
    redirect_uris: ["https://client.example.net/callback", "http://127.0.0.1/callback"],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    ...extra
  };
}

describe("Client ID Metadata Documents: pure rules (#358)", () => {
  test("the authorization server says it accepts metadata documents, and public clients", () => {
    const server = authorizationServerMetadata(base);

    assert.equal(server.client_id_metadata_document_supported, true);
    assert.ok(server.token_endpoint_auth_methods_supported.includes("none"));
  });

  test("a URL-shaped client_id names a document; a registered one does not", () => {
    assert.ok(isClientIdUrlForm(CLIENT_ID));
    assert.ok(isClientIdUrlForm("http://client.example.net/metadata"));
    assert.ok(!isClientIdUrlForm("osoci_abc"));
    assert.ok(!isClientIdUrlForm(undefined));
  });

  test("client identifier URLs: https, a path, normalized, no userinfo, fragment or dot segments", () => {
    assert.ok(parseClientIdUrl(CLIENT_ID, base));
    assert.ok(parseClientIdUrl("https://claude.ai/oauth/claude-code-client-metadata", base));
    assert.ok(parseClientIdUrl("https://client.example.net:8443/metadata", base));

    for (const refused of [
      "http://client.example.net/metadata.json",
      "https://client.example.net/",
      "https://client.example.net",
      "https://user:pass@client.example.net/metadata.json",
      "https://client.example.net/metadata.json#x",
      "https://client.example.net/a/../metadata.json",
      "https://client.example.net/./metadata.json",
      "https://Client.Example.net/metadata.json",
      "https://client.example.net:443/metadata.json",
      "https://oso.example.com/client.json",
      `https://client.example.net/${"x".repeat(2000)}`
    ]) {
      assert.equal(parseClientIdUrl(refused, base), null, refused);
    }
  });

  test("special-use addresses are never fetched", () => {
    for (const blocked of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "192.0.2.1",
      "198.18.0.1",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fe80::1",
      "fc00::1",
      "fd12:3456::1",
      "::ffff:127.0.0.1",
      "::ffff:8.8.8.8",
      "64:ff9b::a00:1",
      "2001:db8::1",
      "2002:a00:1::1",
      "ff02::1",
      "not-an-address"
    ]) {
      assert.ok(isSpecialUseAddress(blocked), blocked);
    }

    for (const allowed of ["8.8.8.8", "93.184.215.14", "1.1.1.1", "2606:4700:4700::1111", "2a00:1450:4001::200e"]) {
      assert.ok(!isSpecialUseAddress(allowed), allowed);
    }
  });

  test("a document must name its own URL and be a public client", () => {
    const parsed = parseClientMetadataDocument(CLIENT_ID, document());

    assert.deepEqual(parsed, {
      clientId: CLIENT_ID,
      name: "Example client",
      host: "client.example.net",
      redirectUris: ["https://client.example.net/callback", "http://127.0.0.1/callback"]
    });

    assert.equal(parseClientMetadataDocument(CLIENT_ID, document({ client_id: `${CLIENT_ID}x` })), null);
    assert.equal(parseClientMetadataDocument(CLIENT_ID, document({ client_id: undefined })), null);
    assert.equal(parseClientMetadataDocument(CLIENT_ID, [document()]), null);
    assert.equal(parseClientMetadataDocument(CLIENT_ID, "text"), null);
    assert.equal(parseClientMetadataDocument(CLIENT_ID, document({ client_secret: "s" })), null);
    assert.equal(parseClientMetadataDocument(CLIENT_ID, document({ client_secret_expires_at: 0 })), null);
  });

  test("token endpoint methods: none is required, shared secrets are refused, the list wins", () => {
    const parse = (extra: Record<string, unknown>) =>
      parseClientMetadataDocument(CLIENT_ID, document({ token_endpoint_auth_method: undefined, ...extra }));

    assert.ok(parse({}), "neither property means none");
    assert.ok(parse({ token_endpoint_auth_methods_supported: ["none", "private_key_jwt"] }));
    assert.ok(parse({ token_endpoint_auth_methods_supported: ["none"], token_endpoint_auth_method: "none" }));
    assert.equal(parse({ token_endpoint_auth_method: "client_secret_basic" }), null);
    assert.equal(parse({ token_endpoint_auth_method: "private_key_jwt" }), null);
    assert.equal(parse({ token_endpoint_auth_methods_supported: ["none", "client_secret_post"] }), null);
    assert.equal(parse({ token_endpoint_auth_methods_supported: ["private_key_jwt"] }), null);
    assert.equal(
      parse({ token_endpoint_auth_methods_supported: ["none"], token_endpoint_auth_method: "private_key_jwt" }),
      null
    );
    assert.equal(parse({ token_endpoint_auth_methods_supported: "none" }), null);
  });

  test("grant and response types, return addresses and the name", () => {
    const parse = (extra: Record<string, unknown>) => parseClientMetadataDocument(CLIENT_ID, document(extra));

    assert.ok(parse({ grant_types: undefined, response_types: undefined }));
    assert.equal(parse({ grant_types: ["refresh_token"] }), null);
    assert.equal(parse({ response_types: ["token"] }), null);
    assert.equal(parse({ redirect_uris: undefined }), null);
    assert.equal(parse({ redirect_uris: [] }), null);
    assert.equal(parse({ redirect_uris: ["http://client.example.net/cb", "myapp://cb"] }), null);
    assert.deepEqual(parse({ redirect_uris: ["myapp://cb", "http://localhost/callback"] })?.redirectUris, [
      "http://localhost/callback"
    ]);
    assert.equal(parse({ client_name: undefined })?.name, "client.example.net");
    assert.equal(parse({ client_name: "  " })?.name, "client.example.net");
    assert.equal(parse({ client_name: "x".repeat(500) })?.name.length, 200);
  });

  test("a valid document is cached as its Cache-Control says, within bounds", () => {
    assert.equal(clientMetadataCacheLifetimeMs(null), CLIENT_METADATA_DEFAULT_CACHE_MS);
    assert.equal(clientMetadataCacheLifetimeMs("public"), CLIENT_METADATA_DEFAULT_CACHE_MS);
    assert.equal(clientMetadataCacheLifetimeMs("max-age=60"), 60_000);
    assert.equal(clientMetadataCacheLifetimeMs("public, max-age=31536000"), CLIENT_METADATA_MAX_CACHE_MS);
    assert.equal(clientMetadataCacheLifetimeMs("max-age=0"), 0);
    assert.equal(clientMetadataCacheLifetimeMs("no-store"), 0);
    assert.equal(clientMetadataCacheLifetimeMs("max-age=600, no-cache"), 0);
  });

  test("redirect URIs match exactly, except a loopback port", () => {
    assert.ok(redirectUriMatches("https://claude.ai/api/mcp/auth_callback", "https://claude.ai/api/mcp/auth_callback"));
    assert.ok(redirectUriMatches("http://localhost/callback", "http://localhost:3118/callback"));
    assert.ok(redirectUriMatches("http://127.0.0.1/callback", "http://127.0.0.1:49152/callback"));
    assert.ok(redirectUriMatches("http://127.0.0.1:6274/callback", "http://127.0.0.1:33418/callback"));
    assert.ok(redirectUriMatches("http://[::1]/callback", "http://[::1]:5000/callback"));
    assert.ok(redirectUriMatches("http://localhost:3000/cb?x=1", "http://localhost/cb?x=1"));

    assert.ok(!redirectUriMatches("http://localhost/callback", "http://127.0.0.1:3118/callback"));
    assert.ok(!redirectUriMatches("http://localhost/callback", "http://localhost:3118/other"));
    assert.ok(!redirectUriMatches("http://localhost/callback", "http://localhost:3118/callback?x=1"));
    assert.ok(!redirectUriMatches("http://localhost/callback", "http://localhost:3118/callback#x"));
    assert.ok(!redirectUriMatches("http://localhost/callback", "http://user@localhost:3118/callback"));
    assert.ok(!redirectUriMatches("http://localhost/callback", "https://localhost:3118/callback"));
    assert.ok(!redirectUriMatches("https://localhost/callback", "https://localhost:3118/callback"));
    assert.ok(!redirectUriMatches("https://claude.ai/api/mcp/auth_callback", "https://claude.ai:8443/api/mcp/auth_callback"));
    assert.ok(!redirectUriMatches("https://claude.ai/api/mcp/auth_callback", "https://claude.ai/api/mcp/auth_callback/x"));
    assert.ok(!redirectUriMatches("https://client.example.net/cb", "https://evil.example/cb"));
  });

  test("loopback redirect URIs are recognised for the consent screen's warning", () => {
    assert.ok(isLoopbackRedirectUri("http://localhost:3118/callback"));
    assert.ok(isLoopbackRedirectUri("http://127.0.0.1/callback"));
    assert.ok(!isLoopbackRedirectUri("https://claude.ai/api/mcp/auth_callback"));
    assert.ok(!isLoopbackRedirectUri("not a url"));
  });
});
