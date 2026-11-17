import { build } from "esbuild";
import { lstat, readdir, readFile, unlink } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const output = path.resolve(root, "release");
if (path.dirname(output) !== root || path.basename(output) !== "release") throw new Error("Invalid release target");
try {
  const stat = await lstat(output);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Release folder must not be a symlink");
  for (const entry of await readdir(output, { withFileTypes: true })) {
    if (/^(?:cli|chunk-[A-Z0-9]{8}|-[A-Z0-9]{8})\.mjs$/.test(entry.name)) {
      const file = path.resolve(output, entry.name);
      if (path.dirname(file) !== output || !entry.isFile() || entry.isSymbolicLink()) throw new Error("Invalid generated release file");
      await unlink(file);
    }
  }
} catch (error) { if (error.code !== "ENOENT") throw error; }
const folders = ["contract-schema", "analysis-core", "prd-parser", "demo-parser", "contract-builder", "doc-parser", "diff-engine", "workflow-core"];
const workspaces = new Map();
for (const folder of folders) {
  const manifest = JSON.parse(await readFile(path.join(root, "packages", folder, "package.json"), "utf8"));
  workspaces.set(manifest.name, path.join(root, "packages", folder, "dist/index.js"));
}
await build({
  entryPoints: [path.join(root, "packages/mcp-server/dist/cli.js")],
  outdir: output, outExtension: { ".js": ".mjs" },
  bundle: true, splitting: true, platform: "node", format: "esm", target: "node22",
  packages: "external", sourcemap: false,
  plugins: [{ name: "bundle-private-workspaces", setup(builder) {
    builder.onResolve({ filter: /^@req2spec\// }, args => {
      const resolved = workspaces.get(args.path);
      if (!resolved) throw new Error(`Unresolved private workspace: ${args.path}`);
      return { path: resolved };
    });
  } }],
});
