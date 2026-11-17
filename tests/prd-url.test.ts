import { EventEmitter } from "node:events";
import { describe, expect, it, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: mocks.lookup }));
vi.mock("node:http", () => ({ request: mocks.request }));
vi.mock("node:https", () => ({ request: mocks.request }));
import { readPrdUrl } from "../packages/prd-parser/src/index.js";
import { readPublicTextUrl } from "../packages/analysis-core/src/url.js";

function response(status: number, chunks: Buffer[], location?: string) {
  mocks.request.mockImplementationOnce((_url, _options, callback) => {
    const request = new EventEmitter() as EventEmitter & { end: () => void };
    request.end = () => {
      const incoming = new EventEmitter() as EventEmitter & {
        statusCode: number; headers: Record<string, string>; resume: () => void; destroy: () => void;
      };
      Object.assign(incoming, { statusCode: status, headers: location ? { location } : {}, resume() {}, destroy() {} });
      callback(incoming);
      queueMicrotask(() => {
        chunks.forEach(chunk => incoming.emit("data", chunk));
        incoming.emit("end");
      });
    };
    return request;
  });
}
beforeEach(() => { vi.clearAllMocks(); mocks.lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]); });

describe("PRD public URL bounded transport", () => {
  it("pins the DNS-validated address in both single and all-address lookup modes", async () => {
    response(200, [Buffer.from("# Raw PRD")]);
    expect(await readPrdUrl("https://prd.example/doc")).toBe("# Raw PRD");
    const options = mocks.request.mock.calls[0]![1];
    const single = vi.fn();
    options.lookup("rebound.example", {}, single);
    expect(single).toHaveBeenCalledWith(null, "8.8.8.8", 4);
    const all = vi.fn();
    options.lookup("rebound.example", { all: true }, all);
    expect(all).toHaveBeenCalledWith(null, [{ address: "8.8.8.8", family: 4 }]);
    expect(mocks.lookup).toHaveBeenCalledTimes(1);
    expect(options.agent).toBe(false);
  });
  it("revalidates each redirect and prevents private destination access", async () => {
    response(302, [], "http://127.0.0.1/private");
    mocks.lookup.mockResolvedValueOnce([{ address: "8.8.8.8", family: 4 }])
      .mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }]);
    await expect(readPrdUrl("https://prd.example/doc")).rejects.toMatchObject({ errorCode: "UNSUPPORTED_INPUT" });
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });
  it("rejects mixed public/private DNS answers", async () => {
    mocks.lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }, { address: "10.0.0.1", family: 4 }]);
    await expect(readPrdUrl("https://prd.example/doc")).rejects.toMatchObject({ errorCode: "UNSUPPORTED_INPUT" });
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it("limits redirect count", async () => {
    for (let index = 0; index < 4; index++) response(302, [], "/next");
    await expect(readPrdUrl("https://prd.example/doc")).rejects.toMatchObject({ errorCode: "NETWORK_ERROR" });
    expect(mocks.request).toHaveBeenCalledTimes(4);
  });
  it("limits streamed bytes even without Content-Length", async () => {
    response(200, [Buffer.alloc(1024 * 1024), Buffer.alloc(1024 * 1024 + 1)]);
    await expect(readPrdUrl("https://prd.example/doc")).rejects.toMatchObject({ errorCode: "INPUT_TOO_LARGE" });
  });
  it.each([
    Buffer.from("<!doctype html><html>Login</html>"),
    Buffer.from([0xc0, 0xaf]),
  ])("rejects HTML/login pages and invalid UTF-8", async bytes => {
    response(200, [bytes]);
    await expect(readPrdUrl("https://prd.example/doc")).rejects.toMatchObject({ errorCode: "UNSUPPORTED_INPUT" });
  });
  it("sanitizes transport errors", async () => {
    mocks.request.mockImplementationOnce(() => {
      const request = new EventEmitter() as EventEmitter & { end: () => void };
      request.end = () => queueMicrotask(() => request.emit("error", new Error("secret transport internals")));
      return request;
    });
    await expect(readPrdUrl("https://prd.example/doc")).rejects.toMatchObject({ errorCode: "NETWORK_ERROR", message: "Unable to fetch PRD URL" });
  });
  it("permits API HTML while preserving public DNS pinning and bounded redirects", async () => {
    response(302, [], "/export");
    response(200, [Buffer.from("<html><h1>ShowDoc export</h1></html>")]);
    expect(await readPublicTextUrl("https://api.example/doc")).toContain("ShowDoc export");
    expect(mocks.lookup).toHaveBeenCalledTimes(2);
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });
  it("rejects credentialed/non-HTTP API URLs before DNS or transport access", async () => {
    for (const url of ["file:///private", "https://secret:password@example.test/doc"]) {
      await expect(readPublicTextUrl(url)).rejects.toMatchObject({ errorCode: "UNSUPPORTED_INPUT" });
    }
    expect(mocks.lookup).not.toHaveBeenCalled();
  });
  it("rejects API invalid UTF-8 and aborted streams", async () => {
    response(200, [Buffer.from([0xc0, 0xaf])]);
    await expect(readPublicTextUrl("https://api.example/doc")).rejects.toMatchObject({ errorCode: "UNSUPPORTED_INPUT" });
    mocks.request.mockImplementationOnce((_url, _options, callback) => {
      const request = new EventEmitter() as EventEmitter & { end: () => void };
      request.end = () => {
        const incoming = new EventEmitter() as EventEmitter & { statusCode: number; headers: object };
        Object.assign(incoming, { statusCode: 200, headers: {} });
        callback(incoming);
        queueMicrotask(() => incoming.emit("aborted"));
      };
      return request;
    });
    await expect(readPublicTextUrl("https://api.example/doc")).rejects.toMatchObject({ errorCode: "NETWORK_ERROR" });
  });
});
