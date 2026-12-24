// Preloaded into a worker process by worker-sign-in-library.serial.ts: says so, once, when the
// process loads the sign-in library or the app's set-up of it, and what asked for it.
import { registerHooks } from "node:module";

let reported = false;

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);

    if (!reported && /\/node_modules\/better-auth\/|\/src\/server\/auth\/auth\.ts$/.test(resolved.url)) {
      reported = true;
      process.stdout.write(
        `${JSON.stringify({ event: "sign-in-library-loaded", specifier, from: context.parentURL })}\n`
      );
    }

    return resolved;
  }
});
