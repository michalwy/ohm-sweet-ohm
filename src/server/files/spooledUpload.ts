import { randomUUID } from "node:crypto";
import { open, unlink, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import type { PicturePart } from "./pictureContent";
import { fileTooLarge } from "./storedFileError";

/**
 * An upload on its way to the store (#910, ADR 0057 § 3). It waits in a file of the system's temporary
 * directory, never whole in memory, until it is there completely: only then is known how long it is and
 * what it is, and that it did not break off. The file loses its name as soon as it is open, so nothing of it
 * is left when the process stops. Not for anything that is needed later (ADR 0046).
 */

const CHUNK_BYTES = 64 * 1024;

/** How many uploads one process takes in at once; the next ones wait. It bounds the temporary directory. */
export const UPLOADS_AT_ONCE = 4;

export class SpooledUpload {
  private constructor(
    private readonly handle: FileHandle,
    readonly size: number
  ) {}

  /** Reads `content` to its end, or up to `maxBytes`: one byte more is refused there and then. */
  static async receive(content: AsyncIterable<Uint8Array>, maxBytes: number): Promise<SpooledUpload> {
    const name = path.join(tmpdir(), `oso-upload-${randomUUID()}`);
    const handle = await open(name, "wx+", 0o600);

    try {
      await unlink(name);

      let size = 0;

      for await (const chunk of content) {
        if (size + chunk.byteLength > maxBytes) {
          throw fileTooLarge(maxBytes);
        }

        for (let written = 0; written < chunk.byteLength; ) {
          written += (await handle.write(chunk, written, chunk.byteLength - written, size + written)).bytesWritten;
        }

        size += chunk.byteLength;
      }

      return new SpooledUpload(handle, size);
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  async read(offset: number, length: number): Promise<Buffer> {
    const wanted = Math.max(0, Math.min(length, this.size - offset));
    const bytes = Buffer.allocUnsafe(wanted);
    let filled = 0;

    while (filled < wanted) {
      const { bytesRead } = await this.handle.read(bytes, filled, wanted - filled, offset + filled);

      if (bytesRead === 0) {
        break;
      }

      filled += bytesRead;
    }

    return bytes.subarray(0, filled);
  }

  /** These pieces of it, one after another; all of it when none are named. */
  stream(parts: readonly PicturePart[] = [{ from: 0, to: this.size }]): Readable {
    return Readable.from(this.chunks(parts), { objectMode: false });
  }

  private async *chunks(parts: readonly PicturePart[]) {
    for (const part of parts) {
      if (Buffer.isBuffer(part)) {
        yield part;
        continue;
      }

      for (let offset = part.from; offset < part.to; offset += CHUNK_BYTES) {
        yield await this.read(offset, Math.min(CHUNK_BYTES, part.to - offset));
      }
    }
  }

  close(): Promise<void> {
    return this.handle.close();
  }
}

/** Runs at most `limit` at once, in the order they came. */
export function takeTurns(limit: number) {
  let running = 0;
  const waiting: (() => void)[] = [];

  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (running >= limit) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      running += 1;
    }

    try {
      return await run();
    } finally {
      const next = waiting.shift();

      if (next) {
        next();
      } else {
        running -= 1;
      }
    }
  };
}
