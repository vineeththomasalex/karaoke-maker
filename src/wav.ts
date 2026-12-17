export const MAX_DURATION_SECONDS = 600;
export const MAX_FILE_BYTES = 256 * 1024 * 1024;

export interface WavInfo {
  sampleRate: number;
  channels: number;
  frames: number;
  bits: number;
  duration: number;
}

function fourCC(view: DataView, offset: number): string {
  return String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset, 4));
}

export async function inspectWav(file: Blob): Promise<WavInfo> {
  if (file.size > MAX_FILE_BYTES) throw new Error("Choose a WAV smaller than 256 MiB.");
  if (file.size < 44) throw new Error("This file is too short to contain valid WAV audio.");
  const head = new DataView(await file.slice(0, 12).arrayBuffer());
  if (fourCC(head, 0) !== "RIFF" || fourCC(head, 8) !== "WAVE")
    throw new Error("Choose an uncompressed PCM or float WAV file.");
  const limit = head.getUint32(4, true) + 8;
  if (limit > file.size || limit < 44) throw new Error("The WAV header is truncated or invalid.");
  let format: { sampleRate: number; channels: number; bits: number; block: number } | undefined;
  let dataBytes: number | undefined;
  let position = 12;
  let chunks = 0;
  while (position + 8 <= limit && (format === undefined || dataBytes === undefined)) {
    if (++chunks > 1024) throw new Error("This WAV has too many metadata chunks.");
    const header = new DataView(await file.slice(position, position + 8).arrayBuffer());
    const id = fourCC(header, 0);
    const size = header.getUint32(4, true);
    if (position + 8 + size > limit) throw new Error("A WAV chunk is incomplete.");
    if (id === "fmt ") {
      if (size < 16) throw new Error("The WAV format chunk is invalid.");
      const data = new DataView(await file.slice(position + 8, position + 8 + Math.min(size, 40)).arrayBuffer());
      const encoding = data.getUint16(0, true);
      const channels = data.getUint16(2, true);
      const sampleRate = data.getUint32(4, true);
      const block = data.getUint16(12, true);
      const bits = data.getUint16(14, true);
      if (channels < 1 || channels > 2) throw new Error("Choose a mono or stereo WAV.");
      if (!(encoding === 1 && [16, 24, 32].includes(bits)) && !(encoding === 3 && bits === 32))
        throw new Error("Export your file as 16/24/32-bit PCM or 32-bit float WAV.");
      if (sampleRate < 8000 || sampleRate > 192000 || block !== channels * bits / 8)
        throw new Error("The WAV sample rate or frame layout is unsupported.");
      format = { channels, sampleRate, block, bits };
    } else if (id === "data") dataBytes = size;
    position += 8 + size + (size % 2);
  }
  if (!format || dataBytes === undefined || dataBytes === 0 || dataBytes % format.block !== 0)
    throw new Error("This WAV does not contain complete audio frames.");
  const frames = dataBytes / format.block;
  if (frames >= format.sampleRate * MAX_DURATION_SECONDS)
    throw new Error("Choose audio shorter than 10 minutes.");
  return { ...format, frames, duration: frames / format.sampleRate };
}

export function encodeWav(channels: readonly Float32Array[], gain = 1, sampleRate = 44100): ArrayBuffer {
  if (channels.length !== 2 || !channels[0].length || channels[0].length !== channels[1].length)
    throw new Error("Cannot export an invalid stereo result.");
  const frames = channels[0].length;
  const bytes = new ArrayBuffer(44 + frames * 4);
  const view = new DataView(bytes);
  const text = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index));
  };
  text(0, "RIFF");
  view.setUint32(4, bytes.byteLength - 8, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, frames * 4, true);
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < 2; channel++) {
      const value = channels[channel][frame] * gain;
      if (!Number.isFinite(value) || Math.abs(value) >= 1)
        throw new Error("Audio export would clip or contain an invalid sample.");
      view.setInt16(44 + frame * 4 + channel * 2, Math.round(value * 32767), true);
    }
  }
  return bytes;
}
