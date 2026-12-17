/**
 * Application version.
 *
 * The production container image bakes the release version into the OSO_VERSION
 * environment variable at build time from the git tag (see the OSO_VERSION build
 * arg in the Dockerfile and the publish-image CI job). Local and non-release
 * builds fall back to "dev".
 */
export function getAppVersion(): string {
  const version = process.env.OSO_VERSION?.trim();
  return version && version.length > 0 ? version : "dev";
}

/**
 * Human-facing label for the app version, e.g. "v1.4.0" for a release or "dev"
 * for local/non-release builds.
 */
export function getAppVersionLabel(): string {
  const version = getAppVersion();
  return version === "dev" ? "dev" : `v${version}`;
}

/**
 * The committer time of the commit this build was made from (#514, ADR 0041), baked into the
 * release image as OSO_COMMIT_DATE (ISO 8601) by CI. Null for a build without it — a local
 * checkout — which is taken to contain every fix.
 */
export function getBuildCommitDate(): Date | null {
  const value = process.env.OSO_COMMIT_DATE?.trim();
  const time = value ? Date.parse(value) : Number.NaN;

  return Number.isNaN(time) ? null : new Date(time);
}
