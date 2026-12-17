/*
 * SPDX-License-Identifier: Apache-2.0
 * Spleeter inference/masking pipeline adapted from sherpa-onnx,
 * copyright (c) 2025 Xiaomi Corporation, author Fangjun Kuang.
 * Modified for browser WASM, verified model caching, fixed-size chunks and local WAV export.
 * See THIRD-PARTY-NOTICES.md.
 */
import * as ort from "onnxruntime-web/wasm";
import models from "./models.json";
import { SpectralProcessor, BLOCK_FRAMES, SAMPLE_RATE } from "./dsp.ts";
import { encodeWav } from "./wav.ts";

export interface EngineProgress {
  stage: "model" | "preparing" | "separating" | "encoding";
  message: string;
  completed?: number;
  total?: number;
}

async function modelBytes(
  entry: (typeof models.files)[number], base: string, progress: (event: EngineProgress) => void
): Promise<Uint8Array<ArrayBuffer>> {
  const url = new URL(entry.path, base).href;
  const cacheKey = `${url}?sha256=${entry.sha256}`;
  const verify = async (buffer: ArrayBuffer) => {
    if (buffer.byteLength !== entry.bytes) return false;
    const hash = await crypto.subtle.digest("SHA-256", buffer);
    return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("") === entry.sha256;
  };
  let cache: Cache | undefined;
  try { cache = await caches.open("karaoke-models-v1"); }
  catch { progress({ stage: "model", message: "Model caching is unavailable; this session will use a fresh download." }); }
  const cached = await cache?.match(cacheKey);
  if (cached) {
    const buffer = await cached.arrayBuffer();
    if (await verify(buffer)) return new Uint8Array(buffer);
    await cache?.delete(cacheKey);
    progress({ stage: "model", message: "Refreshing a damaged model cache." });
  }
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`Model download failed (HTTP ${response.status}). Try again when connected.`);
  const reader = response.body.getReader();
  const data = new Uint8Array(entry.bytes);
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (received + value.length > data.length) {
      await reader.cancel();
      throw new Error("The downloaded model is larger than expected.");
    }
    data.set(value, received);
    received += value.length;
    progress({ stage: "model", message: `Downloading ${entry.name} model`, completed: received, total: entry.bytes });
  }
  if (received !== data.length || !(await verify(data.buffer)))
    throw new Error("Model integrity verification failed. The file was not used.");
  try { await cache?.put(cacheKey, new Response(data)); }
  catch { progress({ stage: "model", message: "Model loaded, but browser storage could not cache it for next time." }); }
  return data;
}

export async function separate(
  channels: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>],
  base: string, progress: (event: EngineProgress) => void
) {
  if (!channels[0].length || channels[0].length !== channels[1].length ||
      channels[0].length >= SAMPLE_RATE * 600)
    throw new Error("Expected stereo audio shorter than 10 minutes.");
  let inputPeak = 0;
  for (const channel of channels) for (const value of channel) {
    if (!Number.isFinite(value)) throw new Error("This file contains invalid audio samples.");
    inputPeak = Math.max(inputPeak, Math.abs(value));
  }
  const inputGain = inputPeak >= 1 ? 0.9 / inputPeak : 1;
  if (inputGain !== 1) for (const channel of channels) {
    for (let index = 0; index < channel.length; index++) channel[index] *= inputGain;
  }
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = new URL("ort/", base).href;
  const sessions: ort.InferenceSession[] = [];
  const started = performance.now();
  try {
    for (const model of models.files) {
      const bytes = await modelBytes(model, base, progress);
      progress({ stage: "preparing", message: `Preparing ${model.name} model on CPU` });
      sessions.push(await ort.InferenceSession.create(bytes, {
        executionProviders: ["wasm"], graphOptimizationLevel: "all"
      }));
    }
    const processor = new SpectralProcessor(channels);
    const processingStarted = performance.now();
    for (let frame = 0; frame < processor.totalFrames; frame += BLOCK_FRAMES) {
      const count = processor.analyze(frame);
      const input = new ort.Tensor("float32", processor.magnitude, [2, 1, BLOCK_FRAMES, 1024]);
      let vocals: ort.Tensor | undefined;
      let accompaniment: ort.Tensor | undefined;
      try {
        vocals = (await sessions[0].run({ x: input })).y;
        accompaniment = (await sessions[1].run({ x: input })).y;
        if (!(vocals.data instanceof Float32Array) || !(accompaniment.data instanceof Float32Array))
          throw new Error("The model returned an unsupported sample type.");
        processor.reconstruct(frame, count, vocals.data, accompaniment.data);
      } finally {
        input.dispose();
        vocals?.dispose();
        accompaniment?.dispose();
      }
      progress({ stage: "separating", message: "Separating vocals", completed: frame + count, total: processor.totalFrames });
    }
    const result = processor.finish();
    const processingMs = performance.now() - processingStarted;
    const exportGain = result.peak >= 1 ? 0.95 / result.peak : 1;
    progress({ stage: "encoding", message: "Preparing your WAV download" });
    return {
      karaoke: encodeWav(result.channels, exportGain),
      original: inputGain !== 1 || exportGain !== 1 ? encodeWav(channels, exportGain) : undefined,
      duration: channels[0].length / SAMPLE_RATE,
      sampleRate: SAMPLE_RATE,
      frames: channels[0].length,
      gain: inputGain * exportGain,
      processingMs,
      elapsedMs: performance.now() - started,
      scratchBytes: processor.scratchBytes,
      waveformBytes: channels[0].byteLength * 4,
      provider: "wasm" as const,
      threads: 1
    };
  } finally {
    for (const session of sessions) await session.release();
  }
}
