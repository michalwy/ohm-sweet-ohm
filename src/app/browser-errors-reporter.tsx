import { BrowserErrorsListener } from "@/app/browser-errors-listener";
import { reportsBrowserErrors } from "@/server/telemetry/telemetry";

/** In every layout of pages that only signed-in people see (#658). Nothing where errors are not reported. */
export function BrowserErrorsReporter() {
  return reportsBrowserErrors() ? <BrowserErrorsListener /> : null;
}
