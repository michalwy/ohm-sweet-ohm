import type { Readable } from "node:stream";

import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectCommand,
  S3Client
} from "@aws-sdk/client-s3";

import { assertKey, FileStoreUnavailableError, type FileStore } from "./fileStore";
import type { S3StoreSetting } from "./fileStoreSetting";

/**
 * Any storage that speaks the S3 interface. Only its common ground is used: one request per object, the
 * bucket in the path, and no checksums beyond what the signature asks for, which not every store knows.
 */
export function createS3Store({ endpoint, region, bucket, accessKeyId, secretAccessKey }: S3StoreSetting): FileStore {
  const client = new S3Client({
    endpoint,
    region,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    maxAttempts: 3,
    // What goes wrong is logged by `logStoreUnavailable`, in the app's form and without an address.
    logger: { trace() {}, debug() {}, info() {}, warn() {}, error() {} },
    // A store that is away must not hold a request; `socketTimeout` is silence, not the whole transfer.
    requestHandler: { connectionTimeout: 5_000, socketTimeout: 30_000 }
  });

  const unavailable = (operation: string) => (error: unknown) => {
    throw new FileStoreUnavailableError(operation, error);
  };

  return {
    id: `s3:${bucket}`,

    async put(key, content, size) {
      assertKey(key);
      await client
        .send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: content,
            ContentLength: size,
            ContentType: "application/octet-stream"
          })
        )
        .catch((error: unknown) => {
          content.destroy();

          return unavailable("put")(error);
        });
    },

    async get(key) {
      assertKey(key);

      try {
        const { Body, ContentLength } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));

        if (!Body || ContentLength === undefined) {
          throw new Error("An answer without a content.");
        }

        return { content: Body as Readable, size: ContentLength };
      } catch (error) {
        return error instanceof NoSuchKey ? null : unavailable("get")(error);
      }
    },

    async remove(key) {
      assertKey(key);
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })).catch(unavailable("remove"));
    },

    async *list(prefix) {
      let ContinuationToken: string | undefined;

      do {
        const page = await client
          .send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken }))
          .catch(unavailable("list"));

        yield (page.Contents ?? []).flatMap(({ Key, LastModified }) =>
          Key && LastModified ? [{ key: Key, modifiedAt: LastModified }] : []
        );
        ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (ContinuationToken);
    }
  };
}
