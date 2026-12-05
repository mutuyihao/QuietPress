import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { isPublicIpAddress } from "@/lib/public-address";
import { detectImageMime, isSafeRemoteMediaUrl } from "@/lib/migration/utils";

const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 15_000;

function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

async function openResponse(
  url: URL,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(hostname);
  const addresses = family
    ? [{ address: hostname, family }]
    : await withAbort(lookup(hostname, { all: true, verbatim: true }), signal);
  if (
    !addresses.length ||
    addresses.some(({ address }) => !isPublicIpAddress(address))
  )
    throw new Error("URL must resolve only to public IP addresses");

  // Validate and connect using the same answers: a second DNS resolution could
  // otherwise switch to a private address after the check (DNS rebinding).
  const pinnedLookup: LookupFunction = (_host, options, callback) => {
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  };
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const request = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = request(
      url,
      {
        method: "GET",
        agent: false,
        lookup: pinnedLookup,
        signal,
        headers: { Accept: "image/*", "Accept-Encoding": "identity" },
      },
      resolve,
    );
    req.once("error", reject);
    req.end();
  });
}

/** A bounded, DNS-pinned downloader shared by migration, MCP and backups. */
export async function fetchRemoteImage(
  value: string,
  maxSizeBytes: number,
): Promise<{ buffer: Buffer; contentType: string }> {
  if (!Number.isSafeInteger(maxSizeBytes) || maxSizeBytes <= 0)
    throw new Error("Invalid remote image size limit");
  let url = new URL(value);
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error("Remote image download timed out")),
    DOWNLOAD_TIMEOUT_MS,
  );
  timer.unref();
  try {
    for (let redirects = 0; ; redirects++) {
      if (!isSafeRemoteMediaUrl(url.href))
        throw new Error("URL must be a public HTTP(S) image URL");
      const response = await openResponse(url, controller.signal);
      try {
        const status = response.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status)) {
          if (!response.headers.location || redirects >= MAX_REDIRECTS)
            throw new Error(
              "Remote image redirect limit exceeded or destination missing",
            );
          url = new URL(response.headers.location, url);
          continue;
        }
        if (status < 200 || status >= 300)
          throw new Error(`Fetch failed with ${status}`);
        const contentLength = Number(response.headers["content-length"] || 0);
        if (Number.isFinite(contentLength) && contentLength > maxSizeBytes)
          throw new Error("Remote image is larger than the configured limit");
        const encoding = response.headers["content-encoding"];
        if (encoding && encoding !== "identity")
          throw new Error(
            "Compressed remote image responses are not supported",
          );

        const chunks: Buffer[] = [];
        let size = 0;
        for await (const value of response) {
          const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
          size += chunk.length;
          if (size > maxSizeBytes)
            throw new Error("Remote image is larger than the configured limit");
          chunks.push(chunk);
        }
        const buffer = Buffer.concat(chunks, size);
        const contentType = detectImageMime(buffer);
        if (!contentType)
          throw new Error("Remote file is not a supported image");
        return { buffer, contentType };
      } finally {
        response.destroy();
      }
    }
  } finally {
    clearTimeout(timer);
  }
}
