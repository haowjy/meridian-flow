import { createServer } from "node:http";
import {
  CreateBucketCommand,
  PutBucketCorsCommand,
  type PutBucketCorsCommandInput,
  S3Client,
} from "@aws-sdk/client-s3";
import { createS3ObjectStore } from "../../../../apps/server/server/domains/storage/index.js";

const env = (name: string, fallback?: string) => {
  const value = process.env[name] ?? fallback;
  if (!value) throw new Error(`${name} is required`);
  return value;
};
const endpoint = env("S3_ENDPOINT");
const bucket = env("S3_BUCKET", "probe-direct-put");
const credentials = { accessKeyId: env("S3_ACCESS_KEY"), secretAccessKey: env("S3_SECRET_KEY") };
// A hosted bucket's CORS rule is what is under test, and its token can't create buckets.
const hosted = Boolean(process.env.PROBE_ORIGIN);
const origin = process.env.PROBE_ORIGIN ?? "http://localhost:5173";
const store = (ttl: number) =>
  createS3ObjectStore({
    bucket,
    region: process.env.S3_REGION ?? "us-east-1",
    endpoint,
    accessKeyId: credentials.accessKeyId,
    secretAccessKey: credentials.secretAccessKey,
    forcePathStyle: true,
    signedUrlTtlSeconds: ttl,
    createBucketIfMissing: !hosted,
  });

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const unwrap = <T,>(result: { ok: true; value: T } | { ok: false; error: { message: string } }) => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};
const bytes = (size: number, fill: number) => new Uint8Array(size).fill(fill);
const put = (url: string, body: Uint8Array<ArrayBuffer>, headers: Record<string, string>) =>
  fetch(url, { method: "PUT", body, headers });
const run = Date.now().toString(36);

async function prepareDisposableBucket() {
  const s3 = new S3Client({ region: "us-east-1", endpoint, forcePathStyle: true, credentials });
  await s3.send(new CreateBucketCommand({ Bucket: bucket })).catch((error: Error) => {
    if (!/AlreadyOwned|AlreadyExists/.test(error.name)) throw error;
  });
  const cors: PutBucketCorsCommandInput = {
    Bucket: bucket,
    CORSConfiguration: {
      CORSRules: [
        {
          AllowedOrigins: [origin, "*"],
          AllowedMethods: ["PUT", "GET"],
          AllowedHeaders: ["Content-Type"],
          ExposeHeaders: ["ETag"],
          MaxAgeSeconds: 3600,
        },
      ],
    },
  };
  await s3.send(new PutBucketCorsCommand(cors)).then(
    () => console.log("INFO  bucket CORS set (PUT, Content-Type)"),
    (error: Error) =>
      console.log(`INFO  PutBucketCors refused (${error.name}); CORS is the server's setting`),
  );
}

async function main() {
  if (hosted) console.log(`INFO  hosted bucket: its own CORS rule is checked for ${origin}`);
  else await prepareDisposableBucket();

  const main = store(300);
  const incoming = `incoming/probe-${run}/doc`;
  const final = `uploads/probe-${run}/doc`;
  const empty = `uploads/probe-${run}/empty`;
  const big = `uploads/probe-${run}/big`;
  const corsKey = `incoming/probe-${run}/cors`;
  const type = "application/pdf";
  try {
    const signed = unwrap(await main.signPut(incoming, { sizeBytes: 10 }));
    check(
      "signed headers name application/octet-stream",
      signed.headers["Content-Type"] === "application/octet-stream",
    );

    const exact = await put(signed.url, bytes(10, 0x41), signed.headers);
    check("exact length and type is accepted", exact.status === 200, `status ${exact.status}`);
    const wrongLength = await put(signed.url, bytes(11, 0x41), signed.headers);
    check("wrong length is refused", wrongLength.status === 403, `status ${wrongLength.status}`);
    const wrongType = await put(signed.url, bytes(10, 0x41), { "Content-Type": "text/plain" });
    check("wrong type is refused", wrongType.status === 403, `status ${wrongType.status}`);
    const noType = await put(signed.url, bytes(10, 0x41), {});
    check("missing type is refused", noType.status >= 400, `status ${noType.status}`);

    const read = unwrap(await main.getSignedUrl(incoming));
    const readAsWrite = await put(read, bytes(10, 0x41), signed.headers);
    check("a read URL cannot write", readAsWrite.status === 403, `status ${readAsWrite.status}`);

    const replay = await put(signed.url, bytes(10, 0x42), signed.headers);
    check("a repeated PUT replaces the object", replay.status === 200, `status ${replay.status}`);
    const inspected = unwrap(await main.readHead(incoming, 8192));
    check("readHead names the version it read", Boolean(inspected.etag));
    unwrap(await main.copy(incoming, final, { mimeType: type, ifMatch: inspected.etag }));
    const sealed = unwrap(await main.get(final));
    check(
      "a sealing copy sets the sniffed type",
      sealed.mimeType === type,
      `type ${sealed.mimeType}`,
    );
    await put(signed.url, bytes(10, 0x43), signed.headers);
    const stale = await main.copy(incoming, `${final}-stale`, { ifMatch: inspected.etag });
    check("a copy of a replaced version is refused", !stale.ok);
    const finalHead = unwrap(await main.readHead(final, 8192));
    check(
      "a PUT after the copy leaves the copied object as it was",
      finalHead.sizeBytes === 10 && finalHead.head.every((byte) => byte === 0x42),
    );

    unwrap(await main.put(empty, new Uint8Array(), type));
    const emptyHead = unwrap(await main.readHead(empty, 8192));
    check(
      "readHead of an empty object is size 0",
      emptyHead.sizeBytes === 0 && emptyHead.head.length === 0,
    );
    unwrap(await main.put(big, bytes(20_000, 0x44), type));
    const bigHead = unwrap(await main.readHead(big, 8192));
    check(
      "readHead reads only the head",
      bigHead.sizeBytes === 20_000 && bigHead.head.length === 8192,
    );
    const missing = await main.readHead(`uploads/probe-${run}/none`, 8192);
    check(
      "readHead of a missing object is not_found",
      !missing.ok && missing.error.code === "not_found",
    );

    const preflight = await fetch(signed.url, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "PUT",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    check(
      "CORS preflight allows PUT with Content-Type",
      preflight.status < 300 && Boolean(preflight.headers.get("access-control-allow-origin")),
      `status ${preflight.status}, allow-origin ${preflight.headers.get("access-control-allow-origin")}`,
    );
    const withOrigin = await put(
      unwrap(await main.signPut(corsKey, { sizeBytes: 3 })).url,
      bytes(3, 1),
      { ...signed.headers, Origin: origin },
    );
    check(
      "a PUT answers with an allow-origin header",
      withOrigin.status === 200 && Boolean(withOrigin.headers.get("access-control-allow-origin")),
    );

    const short = store(1);
    const expiring = unwrap(await short.signPut(`incoming/probe-${run}/exp`, { sizeBytes: 3 }));
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const expired = await put(expiring.url, bytes(3, 1), { ...expiring.headers, Origin: origin });
    check("an expired URL is refused", expired.status === 403, `status ${expired.status}`);
    console.log(
      `INFO  expired response allow-origin: ${expired.headers.get("access-control-allow-origin")} (R2 sends none; the browser then sees an opaque failure)`,
    );
  } finally {
    for (const key of [incoming, final, empty, big, corsKey]) {
      await main.delete(key).catch(() => {});
    }
  }

  const serve = process.argv.indexOf("--serve");
  if (serve >= 0) await browserCheck(main, Number(process.argv[serve + 1]) || 5190);
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exitCode = failed ? 1 : 0;
}

async function browserCheck(main: ReturnType<typeof store>, port: number) {
  const size = 5 * 1024 * 1024;
  const signed = unwrap(
    await main.signPut(`incoming/probe-${run}/browser`, {
      sizeBytes: size,
    }),
  );
  const page = `<!doctype html><title>direct put</title><pre id=out>working</pre><script>
const file = new File([new Uint8Array(${size}).fill(7)], "x.pdf", { type: "application/pdf" });
const xhr = new XMLHttpRequest();
xhr.open("PUT", ${JSON.stringify(signed.url)});
xhr.setRequestHeader("Content-Type", ${JSON.stringify(signed.headers["Content-Type"])});
let progress = 0;
xhr.upload.onprogress = () => { progress += 1; };
const report = (status) => fetch("/result?status=" + status + "&progress=" + progress).then(() => { document.getElementById("out").textContent = "status " + status; });
xhr.onload = () => report(xhr.status);
xhr.onerror = () => report("error");
xhr.send(file);
</script>`;
  const done = new Promise<{ status: string; progress: string }>((resolve) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://x");
      if (url.pathname === "/result") {
        resolve({
          status: url.searchParams.get("status") ?? "",
          progress: url.searchParams.get("progress") ?? "",
        });
        response.end("ok");
        setTimeout(() => server.close(), 200);
      } else {
        response.setHeader("content-type", "text/html");
        response.end(page);
      }
    });
    server.listen(port, "127.0.0.1", () =>
      console.log(`INFO  open http://127.0.0.1:${port}/ in a browser (waiting up to 120 s)`),
    );
  });
  const result = await Promise.race([
    done,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 120_000)),
  ]);
  check(
    "a browser PUT from another origin succeeds with progress events",
    result?.status === "200" && Number(result.progress) > 0,
    result ? `status ${result.status}, ${result.progress} progress events` : "no report",
  );
  await main.delete(`incoming/probe-${run}/browser`);
}

await main();
