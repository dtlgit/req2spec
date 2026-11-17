import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestPrd } from "../packages/prd-parser/src/index.js";
import { buildImageAudit, validateImageEvidence } from "../packages/contract-builder/src/image-evidence.js";
import type { Contract } from "@req2spec/schema";

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let value = n;
    for (let k = 0; k < 8; k++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[n] = value >>> 0;
  }
  return table;
})();
function crc32(buffer: Buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) value = crcTable[(value ^ byte) & 0xff]! ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}
function png(width: number, height: number, rgb: [number, number, number] = [0, 0, 0]) {
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    for (let x = 0; x < width; x++) {
      const at = row + 1 + x * 3;
      raw[at] = rgb[0]; raw[at + 1] = rgb[1]; raw[at + 2] = rgb[2];
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]);
}

let directory = "";
const file = async (name: string, data: Buffer) => {
  const target = path.join(directory, name);
  await writeFile(target, data);
  return target;
};
const requirement = "用户可在列表页按状态筛选订单，并按页查看。";

beforeAll(async () => { directory = await mkdtemp(path.join(tmpdir(), "req2spec-image-")); });
afterAll(async () => { if (directory) await rm(directory, { recursive: true, force: true }); });

describe("image registration", () => {
  it("registers pixel size and hash without returning recognized text", async () => {
    const source = await file("wireframe.png", png(400, 300));
    const prd = await ingestPrd({ sources: [{ image: source }, { text: requirement, fileName: "prd.md" }] });
    expect(prd.imageSources).toHaveLength(1);
    expect(prd.imageSources?.[0]).toMatchObject({ file: "wireframe.png", format: "png", width: 400, height: 300 });
    expect(prd.imageSources?.[0]?.transcript).toBeUndefined();
    expect(prd.unknowns.some(item => item.includes("未提交转写"))).toBe(true);
    expect(JSON.stringify(prd.imageSources)).not.toContain("sourcePath");
  });

  it("treats a png path source as an image instead of rejecting the format", async () => {
    const source = await file("path-entry.png", png(400, 300));
    const prd = await ingestPrd({ sources: [{ path: source }, { text: requirement, fileName: "prd.md" }] });
    expect(prd.imageSources?.[0]).toMatchObject({ file: "path-entry.png", width: 400, height: 300 });
    await expect(ingestPrd({ path: source } as never)).rejects.toMatchObject({ errorCode: "INVALID_INPUT" });
  });

  it("binds a transcript to the registered image in a second call", async () => {
    const source = await file("table.png", png(420, 320));
    const first = await ingestPrd({ sources: [{ image: source }, { text: requirement, fileName: "prd.md" }] });
    const ref = first.imageSources![0]!.ref;
    const transcript = "[IMAGE] 表头：订单号 | 状态 | 金额\n点击查询按钮后刷新列表";
    const prd = await ingestPrd({ sources: [{ image: source }, { text: requirement, fileName: "prd.md" },
      { transcript: { imageRef: ref, hash: ref, text: transcript, fileName: "table.md" } }] });
    expect(prd.imageSources?.[0]?.transcript?.text).toBe(transcript);
    expect(prd.sourceDocuments?.find(document => document.file === "table.md")?.derivedFrom).toEqual({ imageRef: ref, hash: ref });
    expect(prd.imageSources?.[0]?.ref).toBe(ref);
    // Adding a transcript changes the requirement source, so the composite hash must change.
    expect(prd.hash).not.toBe(first.hash);
  });

  it("changes the composite hash when the image changes", async () => {
    const first = await file("a.png", png(400, 300, [1, 2, 3]));
    const second = await file("b.png", png(500, 300, [1, 2, 3]));
    const withFirst = await ingestPrd({ sources: [{ image: first }, { text: requirement, fileName: "prd.md" }] });
    const withSecond = await ingestPrd({ sources: [{ image: second }, { text: requirement, fileName: "prd.md" }] });
    expect(withFirst.hash).not.toBe(withSecond.hash);
  });

  it("reports a missing image as INPUT_NOT_FOUND instead of an internal error", async () => {
    await expect(ingestPrd({ sources: [{ image: path.join(directory, "absent.png") }, { text: requirement }] }))
      .rejects.toMatchObject({ errorCode: "INPUT_NOT_FOUND" });
    await expect(ingestPrd({ sources: [{ path: path.join(directory, "absent.jpg") }, { text: requirement }] }))
      .rejects.toMatchObject({ errorCode: "INPUT_NOT_FOUND" });
  });

  it("does not count a repeated image against the combined byte limit", async () => {
    const source = await file("repeat.png", png(400, 300));
    const prd = await ingestPrd({ sources: [...Array.from({ length: 9 }, () => ({ image: source })), { text: requirement, fileName: "prd.md" }] });
    expect(prd.imageSources).toHaveLength(1);
  });

  it("requires text requirements alongside images", async () => {
    const source = await file("only.png", png(400, 300));
    await expect(ingestPrd({ sources: [{ image: source }] })).rejects.toMatchObject({ errorCode: "INVALID_INPUT" });
  });

  it("rejects transcripts whose binding disagrees or whose image was not registered", async () => {
    const source = await file("bind.png", png(400, 300));
    const { imageSources } = await ingestPrd({ sources: [{ image: source }, { text: requirement, fileName: "prd.md" }] });
    const ref = imageSources![0]!.ref;
    await expect(ingestPrd({ sources: [{ image: source }, { text: requirement, fileName: "prd.md" },
      { transcript: { imageRef: ref, hash: `sha256:${"0".repeat(64)}`, text: "x" } }] }))
      .rejects.toMatchObject({ errorCode: "INVALID_INPUT" });
  });

  it("rejects unsupported formats, unreadable headers and more than eight images", async () => {
    const svg = await file("wire.svg", Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"));
    await expect(ingestPrd({ sources: [{ image: svg }, { text: requirement, fileName: "prd.md" }] }))
      .rejects.toMatchObject({ errorCode: "UNSUPPORTED_INPUT" });
    const broken = await file("broken.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]));
    await expect(ingestPrd({ sources: [{ image: broken }, { text: requirement, fileName: "prd.md" }] }))
      .rejects.toMatchObject({ errorCode: "UNSUPPORTED_INPUT" });
    const many = await Promise.all(Array.from({ length: 9 }, (_, index) => file(`many-${index}.png`, png(321, 321, [index, 0, 0]))));
    await expect(ingestPrd({ sources: [...many.map(image => ({ image })), { text: requirement, fileName: "prd.md" }] }))
      .rejects.toMatchObject({ errorCode: "INPUT_TOO_LARGE" });
  });
});

describe("image evidence", () => {
  const source = { ref: `sha256:${"a".repeat(64)}`, file: "table.png", format: "png" as const, bytes: 10, width: 400, height: 400 };
  const prd = {
    analysisVersion: "0.1" as const, hash: `sha256:${"b".repeat(64)}`, document: "prd.md",
    sections: [], fields: [], endpoints: [], unknowns: [],
    imageSources: [{ ...source, transcript: { hash: `sha256:${"c".repeat(64)}`, text: "表头：订单号 | 状态" } }],
  } as unknown as Parameters<typeof validateImageEvidence>[1];
  const evidence = {
    type: "image" as const, file: "table.png", loc: "L1", imageRef: source.ref,
    region: { x: 0, y: 0, w: 100, h: 20 }, quote: "订单号",
  };

  it("accepts quotes that occur in the bound transcript", () => {
    expect(() => validateImageEvidence(evidence, prd)).not.toThrow();
  });

  it("rejects quotes that the transcript does not contain", () => {
    expect(() => validateImageEvidence({ ...evidence, quote: "图上没有的字" }, prd)).toThrow(/transcript/);
  });

  it("rejects regions outside the registered pixel size", () => {
    expect(() => validateImageEvidence({ ...evidence, region: { x: 390, y: 0, w: 100, h: 20 } }, prd)).toThrow(/region/);
  });

  it("rejects unregistered images and images without transcripts", () => {
    expect(() => validateImageEvidence({ ...evidence, imageRef: `sha256:${"d".repeat(64)}` }, prd)).toThrow(/unregistered/);
    const bare = { ...prd, imageSources: [{ ...source }] } as typeof prd;
    expect(() => validateImageEvidence(evidence, bare)).toThrow(/transcript/);
  });

  it("reports unverified transcripts, missing regions and unreadable images as audit issues", () => {
    const contract = { endpoints: [{ id: "EP-001", evidence: [evidence], request: { fields: [] }, response: { fields: [] } }] } as unknown as Contract;
    const codes = buildImageAudit(prd, contract).map(issue => issue.code);
    expect(codes).toEqual(["IMAGE_TRANSCRIPT_UNVERIFIED"]);

    const noRegion = { ...evidence, region: undefined } as typeof evidence;
    const missing = buildImageAudit(prd, { endpoints: [{ id: "EP-001", evidence: [noRegion], request: { fields: [] }, response: { fields: [] } }] } as unknown as Contract);
    // A missing region must not suppress the unverifiable-transcript signal.
    expect(missing.map(issue => issue.code)).toEqual(expect.arrayContaining(["IMAGE_REGION_MISSING", "IMAGE_TRANSCRIPT_UNVERIFIED"]));

    const small = { ...prd, imageSources: [{ ...source, width: 200, transcript: { hash: `sha256:${"c".repeat(64)}`, text: "订单号" } }] } as typeof prd;
    const unreadable = buildImageAudit(small, { endpoints: [{ id: "EP-001", evidence: [evidence], request: { fields: [] }, response: { fields: [] } }] } as unknown as Contract);
    expect(unreadable.map(issue => issue.code)).toContain("IMAGE_SOURCE_UNREADABLE");
  });
});
