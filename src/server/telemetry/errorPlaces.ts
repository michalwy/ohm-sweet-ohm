import { readFile } from "node:fs/promises";
import { SourceMap } from "node:module";
import path from "node:path";

import { ownFile, type Place } from "@/server/telemetry/errorReport";

/**
 * Where a call in a built file is in the source (#657). `next build` puts our code, the libraries' and the
 * framework's into the same files, so without this a report could name neither the place nor whose code it
 * is. The build writes a source map beside each file; it is read only here, when an error is reported.
 *
 * A call of a library is left out. A built file without a readable map keeps its own place.
 */
export async function placesInSource(places: Place[], root: string): Promise<Place[]> {
  const found: Place[] = [];

  for (const place of places) {
    if (!place.file.startsWith(".next")) {
      found.push(place);
      continue;
    }

    const map = await sourceMapOf(path.join(root, place.file));

    if (!map) {
      found.push({ file: place.file, line: place.line, column: place.column });
      continue;
    }

    const origin = map.findOrigin(place.line, place.column);

    if (!("fileName" in origin) || typeof origin.fileName !== "string") {
      continue;
    }

    const source = path.posix.join(path.posix.dirname(place.file), decoded(origin.fileName));
    const file = ownFile(source);

    if (file) {
      // The built file's function name is a shortened one, so it is left out.
      found.push({ file, line: origin.lineNumber, column: origin.columnNumber });
    }
  }

  return found;
}

function decoded(text: string) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The last maps read: errors come in runs from one place, and the largest map takes some 50 ms to read. */
const maps = new Map<string, Promise<SourceMap | null>>();
const MAPS_KEPT = 4;

function sourceMapOf(file: string): Promise<SourceMap | null> {
  const kept = maps.get(file) ?? readSourceMap(file);

  maps.delete(file);
  maps.set(file, kept);

  for (const oldest of maps.keys()) {
    if (maps.size <= MAPS_KEPT) break;
    maps.delete(oldest);
  }

  return kept;
}

async function readSourceMap(file: string): Promise<SourceMap | null> {
  try {
    return new SourceMap(JSON.parse(await readFile(`${file}.map`, "utf8")));
  } catch {
    return null;
  }
}
