import { createWriteStream } from "node:fs";
import { mkdir, open, readdir, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";

import { assertKey, FileStoreUnavailableError, type FileStore } from "./fileStore";
import type { DirectoryStoreSetting } from "./fileStoreSetting";

const PAGE = 1000;

/**
 * Files in a directory that every copy of the app and the worker sees. The directory itself is never
 * made: one that is missing is a disk that is not there, and writing beside it would hide that.
 */
export function createDirectoryStore({ directory }: DirectoryStoreSetting): FileStore {
  const pathOf = (key: string) => {
    assertKey(key);

    return path.join(directory, key);
  };

  /** Whether the store itself answers: what is missing in it is missing only then. */
  const requireDirectory = async (operation: string) => {
    const found = await stat(directory).catch((error: unknown) => {
      throw new FileStoreUnavailableError(operation, error);
    });

    if (!found.isDirectory()) {
      throw new FileStoreUnavailableError(operation, { code: "ENOTDIR" });
    }
  };

  return {
    id: "directory",

    async put(key, content, size) {
      const target = pathOf(key);
      const part = `${target}.part`;

      try {
        await requireDirectory("put");
        await mkdir(path.dirname(target)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        });
        // `flush` has the bytes on the disk before the name says that they are there.
        await pipeline(content, createWriteStream(part, { flags: "wx", flush: true }));

        if ((await stat(part)).size !== size) {
          throw Object.assign(new Error("Another size was written."), { code: "ESIZE" });
        }

        await rename(part, target);
      } catch (error) {
        content.destroy();
        await unlink(part).catch(() => undefined);
        throw error instanceof FileStoreUnavailableError ? error : new FileStoreUnavailableError("put", error);
      }
    },

    async get(key) {
      try {
        const handle = await open(pathOf(key), "r");

        try {
          return { size: (await handle.stat()).size, content: handle.createReadStream() };
        } catch (error) {
          await handle.close();
          throw error;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw new FileStoreUnavailableError("get", error);
        }

        await requireDirectory("get");

        return null;
      }
    },

    async remove(key) {
      try {
        await unlink(pathOf(key));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw new FileStoreUnavailableError("remove", error);
        }

        await requireDirectory("remove");
      }
    },

    async *list(prefix) {
      await requireDirectory("list");

      const folder = prefix.replace(/\/$/, "");
      const names = await readdir(path.join(directory, folder)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw new FileStoreUnavailableError("list", error);
      });

      for (let start = 0; start < names.length; start += PAGE) {
        const page: { key: string; modifiedAt: Date }[] = [];

        for (const name of names.slice(start, start + PAGE)) {
          const found = await stat(path.join(directory, folder, name)).catch(() => null);

          // Gone meanwhile, or nothing of ours.
          if (found?.isFile()) {
            page.push({ key: `${folder}/${name}`, modifiedAt: found.mtime });
          }
        }

        yield page;
      }
    }
  };
}
