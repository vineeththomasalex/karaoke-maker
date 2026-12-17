import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const files = [];
for (const name of ["vocals", "accompaniment"]) {
  const path = `models/${name}.onnx`;
  const bytes = await readFile(`public/${path}`);
  files.push({ name, path, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
}
await writeFile("src/models.json", JSON.stringify({
  name: "Spleeter 2-stem",
  precision: "fp16 weights, float32 inputs and outputs",
  source: "https://github.com/k2-fsa/sherpa-onnx/releases/tag/source-separation-models",
  files
}, null, 2) + "\n");
console.log(files);
