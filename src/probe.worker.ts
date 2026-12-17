import * as ort from "onnxruntime-web/wasm";

self.onmessage = async (event: MessageEvent<string>) => {
  const base = event.data;
  try {
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = new URL("ort/", base).href;
    const results = [];
    for (const name of ["vocals", "accompaniment"]) {
      self.postMessage({ progress: `Loading ${name} on WASM CPU` });
      const start = performance.now();
      const session = await ort.InferenceSession.create(new URL(`models/${name}.onnx`, base).href, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all"
      });
      const loaded = performance.now();
      const input = new ort.Tensor("float32", new Float32Array(2 * 512 * 1024).fill(0.1), [2, 1, 512, 1024]);
      const output = await session.run({ x: input });
      const tensor = output.y;
      if (!(tensor.data instanceof Float32Array) || tensor.data.length !== input.data.length)
        throw new Error("Unexpected model output shape or type.");
      results.push({
        name, provider: "wasm", threads: 1, loadMs: loaded - start,
        inferenceMs: performance.now() - loaded,
        dimensions: tensor.dims,
        finite: tensor.data.every(Number.isFinite)
      });
      tensor.dispose();
      input.dispose();
      await session.release();
    }
    self.postMessage({ result: results });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
