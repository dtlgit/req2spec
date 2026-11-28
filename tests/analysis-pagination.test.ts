import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ArtifactStore, readAnalysis } from "../packages/mcp-server/src/tools/artifacts.js";

async function temporary(action: (store: ArtifactStore) => Promise<void>) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "field-pages-"));
  try { await action(new ArtifactStore(directory)); }
  finally {
    if (path.dirname(path.resolve(directory)) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith("field-pages-"))
      throw new Error("Unsafe pagination test cleanup");
    await rm(directory, { recursive: true, force: true });
  }
}

describe("bounded analysis retrieval", () => {
  it("does not load unrelated frontend or diff artifacts for inventory and document views", async () => {
    await temporary(async store => {
      const document1Ref = await store.put("markdown", "# 文档1\n" + "内容".repeat(200));
      const missingRef = `sha256:${"0".repeat(64)}`;
      const ref = await store.put("pipeline", { frontendRef: missingRef, diffRef: missingRef, document1Ref,
        apiInventory: [{ id: "EP-001", name: "查询报表" }] });
      const get = vi.spyOn(store, "get");
      const inventory = await readAnalysis(store, { ref, view: "inventory" });
      expect(inventory.text).toContain("查询报表");
      expect(get.mock.calls.map(args => args[0])).toEqual([ref]);
      get.mockClear();
      const doc = await readAnalysis(store, { ref, view: "document1" });
      expect(doc.text).toContain("# 文档1");
      expect(get.mock.calls.map(args => args[0])).toEqual([ref, document1Ref]);
      await expect(readAnalysis(store, { ref, view: "endpoints" })).rejects.toThrow("reference not found");
    });
  });
  it("caches view text across pages without bypassing dependency tamper detection", async () => {
    await temporary(async store => {
      const docRef = await store.put("markdown", "# 文档1\n" + "完整内容".repeat(300));
      const ref = await store.put("pipeline", { document1Ref: docRef });
      const first = await readAnalysis(store, { ref, view: "document1", limit: 256 });
      const next = await readAnalysis(store, { ref, view: "document1", limit: 12000, offset: first.nextOffset! });
      expect(first.text + next.text).toBe("# 文档1\n" + "完整内容".repeat(300));
      expect(next.complete).toBe(true);
      await writeFile(path.join(store.directory, `${docRef.slice(7)}.json`), "{}");
      await expect(readAnalysis(store, { ref, view: "document1", offset: first.nextOffset! })).rejects.toThrow();
    });
  });
  it("cuts pages on record boundaries so no record is split between calls", async () => {
    await temporary(async store => {
      const sections = Array.from({ length: 4 }, (_, index) => ({
        id: `PRD-00${index + 1}`, heading: `章节${index}`, category: "unknown",
        text: "内容".repeat(20), evidence: { type: "prd", file: "prd.md", loc: `L${index + 1}`, quote: "内容" },
      }));
      const ref = await store.put("prd", { analysis: { hash: `sha256:${"2".repeat(64)}`, document: "prd.md", sections }, source: { text: "占位" } });
      const first = await readAnalysis(store, { ref, view: "sections", limit: 512 });
      expect(first.nextOffset).not.toBeNull();
      expect(first.text.trimEnd().endsWith("}")).toBe(true);
      expect(first.text.split("\n\n").filter(Boolean).map(item => JSON.parse(item)).length).toBeGreaterThan(0);
      const second = await readAnalysis(store, { ref, view: "sections", limit: 512, offset: first.nextOffset! });
      expect(second.text.startsWith("{")).toBe(true);
      expect(() => second.text.split("\n\n").filter(Boolean).map(item => JSON.parse(item))).not.toThrow();
    });
  });
  it("returns verbatim section text in the digest for small sources only", async () => {
    await temporary(async store => {
      const small = Array.from({ length: 2 }, (_, index) => ({
        id: `PRD-00${index + 1}`, heading: `章节${index}`, category: "unknown",
        text: `第${index}章正文`, evidence: { type: "prd", file: "prd.md", loc: `L${index + 1}`, quote: `第${index}章正文` },
      }));
      const hash = `sha256:${"3".repeat(64)}`;
      const smallRef = await store.put("prd", { analysis: { hash, document: "prd.md", sections: small }, source: { text: "占位" } });
      const summary = JSON.parse((await readAnalysis(store, { ref: smallRef, view: "digest" })).text);
      expect(summary.verbatim).toBe(true);
      expect(summary.sections[0].preview).toBe("第0章正文");
      const large = [{ ...small[0], id: "PRD-001", text: "长正文".repeat(1200) }];
      const largeRef = await store.put("prd", { analysis: { hash: `sha256:${"4".repeat(64)}`, document: "prd.md", sections: large }, source: { text: "占位" } });
      const skeleton = JSON.parse((await readAnalysis(store, { ref: largeRef, view: "digest" })).text);
      expect(skeleton.verbatim).toBe(false);
      expect(skeleton.sections[0].preview.endsWith("…")).toBe(true);
      expect(skeleton.sections[0].preview.length).toBeLessThan("长正文".repeat(1200).length);
    });
  });
  it("serializes a selected immutable view only once but revalidates every page", async () => {
    const store = new ArtifactStore();
    let serializations = 0;
    const item = { id: "section", toJSON() { serializations++; return { id: "section", text: "字段".repeat(400) }; } };
    const ref = `sha256:${"1".repeat(64)}`;
    const get = vi.spyOn(store, "get").mockResolvedValue({ version: "1", ref, kind: "prd", value: { sections: [item] } } as any);
    const first = await readAnalysis(store, { ref, view: "sections", limit: 256 });
    await readAnalysis(store, { ref, view: "sections", offset: first.nextOffset!, limit: 12000 });
    expect(serializations).toBe(1);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
