import { createHash, createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * As much of an S3-compatible storage as the app uses (#910): it stores, gives, lists and deletes objects
 * of one bucket, in memory, and refuses a request that is not signed with its key. What a real one does is
 * the client library's business; here it is what the app asks for, and what it does when this one is away.
 */
export const S3_CREDENTIALS = { accessKeyId: "test-key-id", secretAccessKey: "test-secret-key" };

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const hmac = (key: string | Buffer, text: string) => createHmac("sha256", key).update(text).digest();

/** AWS Signature Version 4, over the headers the client says it signed. */
function isSigned(request: IncomingMessage, url: URL): boolean {
  const [, keyId, day, region, signedHeaders, signature] =
    /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d+)\/([^/]+)\/s3\/aws4_request, ?SignedHeaders=([^,]+), ?Signature=(\w+)$/.exec(
      request.headers.authorization ?? ""
    ) ?? [];

  if (keyId !== S3_CREDENTIALS.accessKeyId) {
    return false;
  }

  const encode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const canonical = [
    request.method,
    url.pathname,
    [...url.searchParams].map(([name, value]) => `${encode(name)}=${encode(value)}`).sort().join("&"),
    ...signedHeaders.split(";").map((name) => `${name}:${String(request.headers[name]).trim()}`),
    "",
    signedHeaders,
    request.headers["x-amz-content-sha256"]
  ].join("\n");
  const scope = `${day}/${region}/s3/aws4_request`;
  const key = [region, "s3", "aws4_request"].reduce<Buffer>(hmac, hmac(`AWS4${S3_CREDENTIALS.secretAccessKey}`, day));

  return (
    hmac(key, ["AWS4-HMAC-SHA256", request.headers["x-amz-date"], scope, sha256(canonical)].join("\n")).toString("hex") === signature
  );
}

export async function startS3Server(bucket: string) {
  const objects = new Map<string, { bytes: Buffer; modifiedAt: Date }>();
  /** `isForgetful`: takes an object of any size and keeps only how large it was. */
  const state = { isAway: false, isForgetful: false, pageSize: 1000 };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://localhost");
    const answer = (status: number, body: string | Buffer = "", headers: Record<string, string> = {}) =>
      response.writeHead(status, { "content-length": String(body.length), ...headers }).end(body);
    const fail = (status: number, code: string) =>
      answer(status, `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`, { "content-type": "application/xml" });

    if (state.isAway) {
      request.socket.destroy();
      return;
    }

    if (!isSigned(request, url)) {
      return fail(403, "SignatureDoesNotMatch");
    }

    const key = decodeURIComponent(url.pathname.slice(bucket.length + 2));

    if (!url.pathname.startsWith(`/${bucket}`)) {
      return fail(404, "NoSuchBucket");
    }

    if (request.method === "PUT") {
      const received: Buffer[] = [];
      let size = 0;

      for await (const chunk of request as AsyncIterable<Buffer>) {
        size += chunk.length;

        if (!state.isForgetful) {
          received.push(chunk);
        }
      }

      const bytes = Buffer.concat(received);

      if (size !== Number(request.headers["content-length"])) {
        return fail(400, "IncompleteBody");
      }

      objects.set(key, { bytes, modifiedAt: new Date() });
      return answer(200, "", { etag: '"made-up"' });
    }

    if (request.method === "DELETE") {
      objects.delete(key);
      return response.writeHead(204).end();
    }

    if (!key) {
      const prefix = url.searchParams.get("prefix") ?? "";
      const after = url.searchParams.get("continuation-token") ?? "";
      const names = [...objects.keys()].filter((name) => name.startsWith(prefix) && name > after).sort();
      const page = names.slice(0, state.pageSize);
      const isTruncated = names.length > page.length;

      return answer(
        200,
        `<?xml version="1.0"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><IsTruncated>${isTruncated}</IsTruncated>${
          isTruncated ? `<NextContinuationToken>${page.at(-1)}</NextContinuationToken>` : ""
        }${page
          .map((name) => `<Contents><Key>${name}</Key><LastModified>${objects.get(name)!.modifiedAt.toISOString()}</LastModified><Size>1</Size></Contents>`)
          .join("")}</ListBucketResult>`,
        { "content-type": "application/xml" }
      );
    }

    const found = objects.get(key);

    return found ? answer(200, found.bytes, { "content-type": "application/octet-stream" }) : fail(404, "NoSuchKey");
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    objects,
    state,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    }
  };
}
