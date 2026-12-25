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

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  // Written into the code of the page and of the server as the build makes them: `/api/version` answers
  // the server's, and a page that finds another one than its own is from before an update.
  env: { OSO_BUILD_ID: process.env.OSO_BUILD_ID },
};

export default nextConfig;
