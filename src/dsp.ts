/*
 * SPDX-License-Identifier: Apache-2.0
 * TypeScript adaptation of sherpa-onnx and kaldi-native-fbank's Spleeter/STFT conventions.
 * Reference copyright (c) 2025 Xiaomi Corporation, author Fangjun Kuang.
 * Window reference also credits Karel Vesely, Petr Motlicek, Microsoft Corporation,
 * Johns Hopkins University/Daniel Povey, IMSL/PKU-HKUST/Wei Shi, and Xiaomi Corporation.
 * Modified to process fixed-size spectral blocks and retain only the cropped waveform.
 * See THIRD-PARTY-NOTICES.md for the original references and license texts.
 */
import FFT from "fft.js";

export const SAMPLE_RATE = 44100;
export const FFT_SIZE = 4096;
export const HOP = 1024;
export const BINS = 1024;
export const BLOCK_FRAMES = 512;
export const CONTEXT = 4096;

// Match sherpa-onnx's Spleeter pipeline: periodic Hann, unnormalized forward FFT,
// squared-ratio masks, and window-square-normalized overlap-add.
export class SpectralProcessor {
  readonly window = Float32Array.from({ length: FFT_SIZE },
    (_, index) => 0.5 - 0.5 * Math.cos(2 * Math.PI * index / FFT_SIZE));
  readonly denominator = new Float32Array(HOP);
  readonly real = new Float32Array(2 * BLOCK_FRAMES * BINS);
  readonly imaginary = new Float32Array(this.real.length);
  readonly magnitude = new Float32Array(this.real.length);
  readonly totalFrames: number;
  readonly output: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];
  readonly scratchBytes = this.real.byteLength * 3 + FFT_SIZE * 8 * 5 + HOP * 4;
  private readonly fft = new FFT(FFT_SIZE);
  private readonly frame = new Array<number>(FFT_SIZE).fill(0);
  private readonly spectrum = this.fft.createComplexArray();
  private readonly inverse = this.fft.createComplexArray();
  private readonly channels: readonly Float32Array[];

  constructor(channels: readonly Float32Array[]) {
    if (channels.length !== 2 || channels[0].length === 0 ||
        channels[0].length !== channels[1].length)
      throw new Error("Expected two equally sized, nonempty audio channels.");
    this.channels = channels;
    const paddedLength = Math.ceil((channels[0].length + 2 * CONTEXT) / HOP) * HOP;
    this.totalFrames = 1 + (paddedLength - FFT_SIZE) / HOP;
    this.output = [new Float32Array(channels[0].length), new Float32Array(channels[0].length)];
    // Full context padding means every retained sample has four window contributions.
    for (let phase = 0; phase < HOP; phase++) {
      for (let offset = FFT_SIZE - HOP; offset >= 0; offset -= HOP) {
        const value = this.window[phase + offset];
        this.denominator[phase] += Math.fround(value * value);
      }
    }
  }

  analyze(firstFrame: number): number {
    this.real.fill(0);
    this.imaginary.fill(0);
    this.magnitude.fill(0);
    const count = Math.min(BLOCK_FRAMES, this.totalFrames - firstFrame);
    for (let channel = 0; channel < 2; channel++) {
      const source = this.channels[channel];
      for (let frame = 0; frame < count; frame++) {
        const start = (firstFrame + frame) * HOP - CONTEXT;
        for (let index = 0; index < FFT_SIZE; index++) {
          const position = start + index;
          this.frame[index] = position < 0 || position >= source.length
            ? 0 : Math.fround(source[position] * this.window[index]);
        }
        this.fft.realTransform(this.spectrum, this.frame);
        const offset = (channel * BLOCK_FRAMES + frame) * BINS;
        for (let bin = 0; bin < BINS; bin++) {
          const real = Math.fround(this.spectrum[2 * bin]);
          const imaginary = Math.fround(this.spectrum[2 * bin + 1]);
          this.real[offset + bin] = real;
          this.imaginary[offset + bin] = imaginary;
          this.magnitude[offset + bin] = Math.sqrt(
            Math.fround(Math.fround(real * real) + Math.fround(imaginary * imaginary)));
        }
      }
    }
    return count;
  }

  reconstruct(firstFrame: number, count: number, vocals: Float32Array, accompaniment: Float32Array): void {
    if (vocals.length !== this.magnitude.length || accompaniment.length !== vocals.length)
      throw new Error("The model returned an unexpected number of spectral values.");
    for (let channel = 0; channel < 2; channel++) {
      for (let frame = 0; frame < count; frame++) {
        this.spectrum.fill(0);
        const offset = (channel * BLOCK_FRAMES + frame) * BINS;
        for (let bin = 0; bin < BINS; bin++) {
          const index = offset + bin;
          const v = vocals[index];
          const a = accompaniment[index];
          if (!Number.isFinite(v) || !Number.isFinite(a))
            throw new Error("The separation model produced a non-finite value.");
          const vv = Math.fround(v * v);
          const aa = Math.fround(a * a);
          const denominator = Math.fround(Math.fround(vv + aa) + 1e-10);
          const mask = Math.fround(Math.fround(aa + 5e-11) / denominator);
          this.spectrum[2 * bin] = Math.fround(this.real[index] * mask);
          this.spectrum[2 * bin + 1] = Math.fround(this.imaginary[index] * mask);
        }
        this.fft.completeSpectrum(this.spectrum);
        this.fft.inverseTransform(this.inverse, this.spectrum);
        const start = (firstFrame + frame) * HOP - CONTEXT;
        for (let index = 0; index < FFT_SIZE; index++) {
          const position = start + index;
          if (position >= 0 && position < this.output[channel].length) {
            this.output[channel][position] +=
              Math.fround(Math.fround(this.inverse[2 * index]) * this.window[index]);
          }
        }
      }
    }
  }

  finish(): { channels: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>]; peak: number } {
    let peak = 0;
    for (const channel of this.output) {
      for (let index = 0; index < channel.length; index++) {
        channel[index] /= this.denominator[index % HOP];
        if (!Number.isFinite(channel[index])) throw new Error("Reconstructed audio is invalid.");
        peak = Math.max(peak, Math.abs(channel[index]));
      }
    }
    return { channels: this.output, peak };
  }
}
