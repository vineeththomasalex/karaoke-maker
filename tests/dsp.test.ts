import test from "node:test";
import assert from "node:assert/strict";
import { SpectralProcessor, SAMPLE_RATE, BLOCK_FRAMES, BINS, FFT_SIZE } from "../src/dsp.ts";
import { encodeWav, inspectWav, MAX_FILE_BYTES } from "../src/wav.ts";

test("overlap-add preserves stereo low-frequency audio across model block boundaries", () => {
  const frames = SAMPLE_RATE * 13;
  const input = [64, 93].map((bin) => Float32Array.from({ length: frames },
    (_, index) => 0.2 * Math.sin(2 * Math.PI * bin * index / FFT_SIZE)));
  const processor = new SpectralProcessor(input);
  const vocals = new Float32Array(2 * BLOCK_FRAMES * BINS);
  const accompaniment = new Float32Array(vocals.length).fill(1);
  for (let frame = 0; frame < processor.totalFrames; frame += BLOCK_FRAMES)
    processor.reconstruct(frame, processor.analyze(frame), vocals, accompaniment);
  const output = processor.finish().channels;
  assert.equal(output[0].length, frames);
  let maximumError = 0;
  for (let channel = 0; channel < 2; channel++)
    for (let index = FFT_SIZE; index < frames - FFT_SIZE; index++)
      maximumError = Math.max(maximumError, Math.abs(output[channel][index] - input[channel][index]));
  assert.ok(maximumError < 0.00002, `Reconstruction error: ${maximumError}`);
  assert.ok(processor.scratchBytes < 16 * 1024 * 1024);
});

test("vocal-only predictions suppress the accompaniment rather than returning the mix", () => {
  const input = new Float32Array(4410).fill(0.2);
  const processor = new SpectralProcessor([input, input]);
  const vocals = new Float32Array(2 * BLOCK_FRAMES * BINS).fill(1);
  const accompaniment = new Float32Array(vocals.length);
  processor.reconstruct(0, processor.analyze(0), vocals, accompaniment);
  assert.ok(processor.finish().peak < 1e-8);
  vocals[0] = NaN;
  assert.throws(() => processor.reconstruct(0, 1, vocals, accompaniment), /non-finite/);
});

function makeWav(frames: number, channels = 1, rate = 8000): Blob {
  const data = new ArrayBuffer(44 + frames * channels * 2);
  const view = new DataView(data);
  const text = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index));
  };
  text(0, "RIFF"); view.setUint32(4, data.byteLength - 8, true);
  text(8, "WAVEfmt "); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * channels * 2, true);
  view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, data.byteLength - 44, true);
  return new Blob([data]);
}

test("WAV validation accepts just under ten minutes and rejects the exact limit", async () => {
  assert.equal((await inspectWav(makeWav(8000 * 600 - 1))).frames, 8000 * 600 - 1);
  await assert.rejects(inspectWav(makeWav(8000 * 600)), /shorter than 10 minutes/);
  await assert.rejects(inspectWav(makeWav(8000 * 600 + 1)), /shorter than 10 minutes/);
  await assert.rejects(inspectWav(makeWav(80, 3)), /mono or stereo/);
  await assert.rejects(inspectWav(makeWav(80).slice(0, 44)), /truncated/);
  await assert.rejects(inspectWav(makeWav(0)), /complete audio frames/);
});

test("WAV export retains frame counts and applies the requested shared headroom", async () => {
  const channels = [new Float32Array([0, 0.5, -0.5]), new Float32Array([0.25, 0, -0.25])];
  const wave = encodeWav(channels, 0.5);
  const info = await inspectWav(new Blob([wave]));
  assert.equal(info.frames, 3);
  assert.equal(info.channels, 2);
  const data = new DataView(wave);
  assert.equal(data.getInt16(48, true), Math.round(0.25 * 32767));
  assert.throws(() => encodeWav([new Float32Array([NaN]), new Float32Array([0])]), /invalid/);
  assert.throws(() => encodeWav([new Float32Array([1.2]), new Float32Array([0])]), /clip/);
});

test("the input-size guard runs before reading a large file", async () => {
  class LargeBlob extends Blob {
    get size() { return MAX_FILE_BYTES + 1; }
  }
  await assert.rejects(inspectWav(new LargeBlob()), /256 MiB/);
});
