import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { mkdir, copyFile, readdir } from "node:fs/promises";

const require = createRequire(import.meta.url);
const source = dirname(require.resolve("onnxruntime-web"));
const target = resolve("public", "ort");
await mkdir(target, { recursive: true });
const files = (await readdir(source)).filter((name) =>
  /^ort-wasm-simd-threaded\.(wasm|mjs)$/.test(name));
if (files.length !== 2) throw new Error("Expected the matching ONNX CPU WASM and loader assets.");
for (const name of files) await copyFile(resolve(source, name), resolve(target, name));
console.log("Copied CPU runtime assets:", files.join(", "));
