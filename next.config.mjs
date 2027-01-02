import { randomUUID } from 'node:crypto';

/**
 * Next.js salts the ids of server actions with this key, and makes a new one for each build unless it
 * is given. With a key that stays, an action keeps its id over an update, so a page opened before it
 * goes on working (#676, ADR 0051).
 *
 * It is NOT a secret and must never become one. Its other use is to encrypt what an inline server
 * action closes over; this app has none (`tests/unit/mcpCoverage.test.ts` refuses them), and Next.js
 * writes the key into the build output anyway, which is in the public image. What an action may do is
 * decided by the session and the permission it checks, never by knowing its id.
 *
 * Changing it refuses every page opened before the update.
 */
const SERVER_ACTION_ID_KEY = Buffer.from('ohm-sweet-ohm public action ids!').toString('base64');

process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY ??= SERVER_ACTION_ID_KEY;

/** Which build this is. The build's worker processes inherit it, so all of one build agree on it. */
process.env.OSO_BUILD_ID ??= randomUUID();

/**
 * What every answer says to a browser: a page, an API, a file, "not found" (#843).
 *
 * - No page is shown in a frame. Nothing of ours needs one: signing in and consent open whole pages, and what Claude draws
 *   from an MCP tool is a document of its own, not a page of this app.
 * - The referrer policy is not `no-referrer`: a form without scripts would then arrive with `Origin: null` and be refused,
 *   and a report of an error would no longer know its page (`src/server/telemetry/`).
 * - No `Strict-Transport-Security`: it holds for a host with all its ports, so it would cut off plain HTTP services beside
 *   an installation at home. The proxy that holds the certificate sets it (docs/user-guide/deployment.md).
 *
 * **These headers replace what a route sets itself.** A route with a stricter policy of its own is left out of the source,
 * as the files of feedback and of equipment records are (#911, #897): their policy is what keeps a stranger's file from running
 * as a page of the app.
 */
const SECURITY_HEADERS = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
];
const ALL_BUT_FILES =
  '/((?!admin/feedback/[^/]+/attachments/[^/]+$|api/v1/equipment/[^/]+/files/[^/]+/content$|api/workspaces/[^/]+/equipment/[^/]+/files/[^/]+$).*)';

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  // Written into the code of the page and of the server as the build makes them: `/api/version` answers
  // the server's, and a page that finds another one than its own is from before an update.
  env: { OSO_BUILD_ID: process.env.OSO_BUILD_ID },
  headers: async () => [{ source: ALL_BUT_FILES, headers: SECURITY_HEADERS }],
};

export default nextConfig;
