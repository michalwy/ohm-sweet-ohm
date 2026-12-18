import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from "jose";

/**
 * A small OpenID Connect issuer for the suites (ADR 0045 § 10), so that external identity mode is
 * exercised, refusals included, without a real provider. It serves discovery, its keys, the
 * authorization code flow's two endpoints (with PKCE S256 and the client's secret) and an
 * end-session endpoint, and signs ID tokens with `jose`.
 *
 * There is no login screen: the authorization endpoint answers at once for `person`, the person
 * the test says is signed in at the provider.
 */

export type IssuerPerson = {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
};

type PendingCode = {
  person: IssuerPerson;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  nonce: string | undefined;
};

export type TestIssuerOptions = {
  clientId: string;
  clientSecret: string;
};

export class TestIssuer {
  readonly clientId: string;
  readonly clientSecret: string;
  /** Who is signed in at the provider; the authorization endpoint answers for them. */
  person: IssuerPerson | null = null;
  /** Whether discovery names an end-session endpoint. */
  endSession = true;
  /** Signs the next ID tokens with a key that is not published (a forged token). */
  signWithUnpublishedKey = false;
  /** Puts this nonce in the next ID tokens instead of the one the request carried. */
  nonceOverride: string | null = null;

  private server: Server | null = null;
  private port = 0;
  private readonly codes = new Map<string, PendingCode>();
  private keys: { privateKey: CryptoKey; jwk: JWK } | null = null;
  private strayKey: CryptoKey | null = null;

  constructor(options: TestIssuerOptions) {
    this.clientId = options.clientId;
    this.clientSecret = options.clientSecret;
  }

  get issuer() {
    return `http://127.0.0.1:${this.port}`;
  }

  /** Starts listening, on `port` when given (to come back on the same address), else on any. */
  async start(port = 0) {
    if (!this.keys) {
      const { privateKey, publicKey } = await generateKeyPair("RS256");
      const jwk = { ...(await exportJWK(publicKey)), kid: "test-key-1", alg: "RS256", use: "sig" };
      this.keys = { privateKey, jwk };
      this.strayKey = (await generateKeyPair("RS256")).privateKey;
    }

    this.server = createServer((request, response) => {
      this.handle(request, response).catch((error: unknown) => {
        response.statusCode = 500;
        response.end(String(error));
      });
    });

    await new Promise<void>((resolve) => this.server!.listen(port, "127.0.0.1", resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop() {
    const server = this.server;
    this.server = null;

    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  /**
   * A workspace creation grant (ADR 0045 § 6) for `who` and `slug`, signed with the issuer's
   * published key: a valid one by default, broken in the way `options` says.
   */
  async signGrant(who: { sub: string }, slug: string, options: GrantOptions = {}) {
    const now = Math.floor(Date.now() / 1000) + (options.issuedAt ?? 0);
    const claims: Record<string, unknown> = {
      iss: this.issuer,
      aud: this.clientId,
      sub: who.sub,
      iat: now,
      exp: now + (options.lifetime ?? 300),
      jti: randomBytes(12).toString("base64url"),
      oso_workspace_slug: slug,
      ...options.claims
    };

    for (const [name, value] of Object.entries(claims)) {
      if (value === undefined) {
        delete claims[name];
      }
    }

    return new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "test-key-1", typ: options.typ ?? "oso-workspace-grant+jwt" })
      .sign(options.unpublishedKey ? this.strayKey! : this.keys!.privateKey);
  }

  /**
   * An access token for MCP or the REST API (ADR 0045 § 7, RFC 9068) for `who`, signed with the
   * issuer's published key: a valid one for `audience` by default, broken in the way `options` says.
   */
  async signAccessToken(who: IssuerPerson, audience: string | string[], options: AccessTokenOptions = {}) {
    const now = Math.floor(Date.now() / 1000) + (options.issuedAt ?? 0);
    const claims: Record<string, unknown> = {
      iss: this.issuer,
      aud: audience,
      sub: who.sub,
      iat: now,
      exp: now + (options.lifetime ?? 300),
      client_id: "test-client",
      oso_workspaces: options.workspaces ?? "*",
      oso_access: options.access ?? "read-write",
      ...(options.withProfile ? { email: who.email, email_verified: who.email_verified, name: who.name } : {}),
      ...options.claims
    };

    for (const [name, value] of Object.entries(claims)) {
      if (value === undefined) {
        delete claims[name];
      }
    }

    return new SignJWT(claims)
      .setProtectedHeader({ alg: options.alg ?? "RS256", kid: "test-key-1", typ: options.typ ?? "at+jwt" })
      .sign(options.unpublishedKey ? this.strayKey! : this.keys!.privateKey);
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? "/", this.issuer);

    if (request.method === "GET" && url.pathname === "/.well-known/openid-configuration") {
      return json(response, {
        issuer: this.issuer,
        authorization_endpoint: `${this.issuer}/authorize`,
        token_endpoint: `${this.issuer}/token`,
        jwks_uri: `${this.issuer}/jwks`,
        ...(this.endSession ? { end_session_endpoint: `${this.issuer}/logout` } : {}),
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"]
      });
    }

    if (request.method === "GET" && url.pathname === "/jwks") {
      return json(response, { keys: [this.keys!.jwk] });
    }

    if (request.method === "GET" && url.pathname === "/authorize") {
      return this.authorize(url, response);
    }

    if (request.method === "POST" && url.pathname === "/token") {
      return this.token(request, response);
    }

    if (request.method === "GET" && url.pathname === "/logout") {
      response.statusCode = 200;
      return response.end("signed out");
    }

    response.statusCode = 404;
    response.end();
  }

  private authorize(url: URL, response: ServerResponse) {
    const params = url.searchParams;
    const redirectUri = params.get("redirect_uri") ?? "";

    if (
      params.get("client_id") !== this.clientId ||
      params.get("response_type") !== "code" ||
      params.get("code_challenge_method") !== "S256" ||
      !params.get("code_challenge") ||
      !(params.get("scope") ?? "").split(" ").includes("openid") ||
      !redirectUri
    ) {
      response.statusCode = 400;
      return response.end("invalid authorization request");
    }

    const target = new URL(redirectUri);

    if (!this.person) {
      target.searchParams.set("error", "access_denied");
    } else {
      const code = randomBytes(16).toString("base64url");
      this.codes.set(code, {
        person: this.person,
        clientId: this.clientId,
        redirectUri,
        codeChallenge: params.get("code_challenge")!,
        nonce: params.get("nonce") ?? undefined
      });
      target.searchParams.set("code", code);
    }

    target.searchParams.set("state", params.get("state") ?? "");
    target.searchParams.set("iss", this.issuer);
    response.statusCode = 302;
    response.setHeader("location", target.toString());
    response.end();
  }

  private async token(request: IncomingMessage, response: ServerResponse) {
    const form = new URLSearchParams(await readBody(request));
    const [clientId, clientSecret] = clientCredentials(request, form);

    if (clientId !== this.clientId || clientSecret !== this.clientSecret) {
      response.statusCode = 401;
      return json(response, { error: "invalid_client" });
    }

    const code = form.get("code") ?? "";
    const pending = this.codes.get(code);
    this.codes.delete(code);
    const verifier = form.get("code_verifier") ?? "";

    if (
      form.get("grant_type") !== "authorization_code" ||
      !pending ||
      pending.redirectUri !== form.get("redirect_uri") ||
      createHash("sha256").update(verifier).digest("base64url") !== pending.codeChallenge
    ) {
      response.statusCode = 400;
      return json(response, { error: "invalid_grant" });
    }

    const { sub, ...claims } = pending.person;
    const nonce = this.nonceOverride ?? pending.nonce;
    const idToken = await new SignJWT({ ...claims, ...(nonce ? { nonce } : {}) })
      .setProtectedHeader({ alg: "RS256", kid: "test-key-1", typ: "JWT" })
      .setIssuer(this.issuer)
      .setAudience(this.clientId)
      .setSubject(sub)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(this.signWithUnpublishedKey ? this.strayKey! : this.keys!.privateKey);

    return json(response, {
      access_token: randomBytes(24).toString("base64url"),
      token_type: "Bearer",
      expires_in: 300,
      id_token: idToken,
      scope: "openid email profile"
    });
  }
}

export type GrantOptions = {
  /** The grant's header `typ`; the right one by default. */
  typ?: string;
  /** Overrides or removes (with `undefined`) claims of the grant. */
  claims?: Record<string, unknown>;
  /** Seconds from now the grant was issued; 0 by default. */
  issuedAt?: number;
  /** Seconds from issue to end; 300 by default. */
  lifetime?: number;
  /** Signs with a key that is not published (a forged grant). */
  unpublishedKey?: boolean;
};

export type AccessTokenOptions = {
  /** `oso_workspaces`: `"*"` by default. */
  workspaces?: "*" | string[];
  /** `oso_access`: `read-write` by default. */
  access?: string;
  /** Carries the person's `email`, `email_verified` and `name`. */
  withProfile?: boolean;
  /** The header `typ`; `at+jwt` by default. */
  typ?: string;
  /** The header `alg`; RS256 by default. */
  alg?: string;
  /** Overrides or removes (with `undefined`) claims of the token. */
  claims?: Record<string, unknown>;
  /** Seconds from now the token was issued; 0 by default. */
  issuedAt?: number;
  /** Seconds from issue to end; 300 by default. */
  lifetime?: number;
  /** Signs with a key that is not published (a forged token). */
  unpublishedKey?: boolean;
};

function json(response: ServerResponse, body: unknown) {
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks).toString("utf8");
}

function clientCredentials(request: IncomingMessage, form: URLSearchParams): [string | null, string | null] {
  const header = request.headers.authorization;

  if (header?.startsWith("Basic ")) {
    const [id, secret] = Buffer.from(header.slice(6), "base64").toString("utf8").split(":");
    return [decodeURIComponent(id ?? ""), decodeURIComponent(secret ?? "")];
  }

  return [form.get("client_id"), form.get("client_secret")];
}
