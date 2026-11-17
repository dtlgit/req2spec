import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { AnalysisError } from "./models.js";
import { MAX_FILE_BYTES } from "./io.js";
import { requireNetwork } from "./privacy.js";

export function isPublicAddress(address: string) {
  if (isIP(address) === 4) {
    const [a = 0, b = 0] = address.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0))
      || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)));
  }
  if (isIP(address) === 6) return /^[23][0-9a-f]{3}:/i.test(address) && !/^200[12]:|^2001:db8:/i.test(address);
  return false;
}

// Explicit URL inputs only: validate every redirect and pin DNS to the socket.
export async function readPublicTextUrl(input: string, label = "API document") {
  requireNetwork();
  let url: URL;
  try { url = new URL(input); }
  catch { throw new AnalysisError("INVALID_INPUT", "Invalid document URL"); }
  for (let redirects = 0; redirects <= 3; redirects++) {
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new AnalysisError("UNSUPPORTED_INPUT", `${label} URL must be public HTTP(S) without embedded credentials`);
    }
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const addresses = await Promise.race([
      lookup(hostname, { all: true }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new AnalysisError("NETWORK_ERROR", "Document DNS lookup timed out")), 15_000);
      }),
    ]).catch(() => []).finally(() => clearTimeout(timer));
    if (!addresses.length || addresses.some(item => !isPublicAddress(item.address))) {
      throw new AnalysisError("UNSUPPORTED_INPUT", `Private, local and unresolved ${label} URLs are not allowed; use a local file instead`);
    }
    const pinned = addresses[0]!;
    const response = await new Promise<{ status: number; location?: string; bytes: Buffer }>((resolve, reject) => {
      const send = url.protocol === "https:" ? httpsRequest : httpRequest;
      const request = send(url, { agent: false, signal: AbortSignal.timeout(15_000),
        lookup: (_name, options, callback) => {
          if (options.all) callback(null, [pinned]);
          else callback(null, pinned.address, pinned.family);
        },
        headers: { Accept: "application/json, application/yaml, text/plain, text/markdown, text/html", "Accept-Encoding": "identity" },
      }, incoming => {
        const status = incoming.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status)) {
          incoming.resume();
          resolve({ status, ...(incoming.headers.location ? { location: incoming.headers.location } : {}), bytes: Buffer.alloc(0) });
          incoming.destroy();
          return;
        }
        if (status < 200 || status >= 300) {
          incoming.destroy();
          reject(new AnalysisError("NETWORK_ERROR", `${label} URL did not return a successful document`));
          return;
        }
        const chunks: Buffer[] = [];
        let length = 0;
        let failed = false;
        incoming.on("data", (chunk: Buffer) => {
          if (failed) return;
          length += chunk.length;
          if (length > MAX_FILE_BYTES) {
            failed = true;
            reject(new AnalysisError("INPUT_TOO_LARGE", `${label} URL exceeds the 2 MiB limit`));
            incoming.destroy();
          } else chunks.push(chunk);
        });
        incoming.on("end", () => {
          if (!failed) resolve({ status, bytes: Buffer.concat(chunks) });
        });
        incoming.on("aborted", () => reject(new AnalysisError("NETWORK_ERROR", `Unable to fetch complete ${label}`)));
        incoming.on("error", () => reject(new AnalysisError("NETWORK_ERROR", `Unable to fetch complete ${label}`)));
      });
      request.on("error", () => reject(new AnalysisError("NETWORK_ERROR", `Unable to fetch ${label} URL`)));
      request.end();
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (!response.location) throw new AnalysisError("NETWORK_ERROR", `${label} redirect has no location`);
      try { url = new URL(response.location, url); }
      catch { throw new AnalysisError("NETWORK_ERROR", "Invalid document redirect"); }
      continue;
    }
    try { return new TextDecoder("utf-8", { fatal: true }).decode(response.bytes); }
    catch { throw new AnalysisError("UNSUPPORTED_INPUT", `${label} URL must contain UTF-8 text`); }
  }
  throw new AnalysisError("NETWORK_ERROR", `${label} URL has too many redirects`);
}
