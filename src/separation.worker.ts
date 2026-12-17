import { separate } from "./engine.ts";
import type { EngineProgress } from "./engine.ts";

export interface SeparationRequest {
  channels: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];
  base: string;
}
export type SeparationResult = Awaited<ReturnType<typeof separate>>;
export type WorkerReply =
  | { type: "progress"; progress: EngineProgress }
  | { type: "result"; result: SeparationResult }
  | { type: "error"; message: string };

self.onmessage = async (event: MessageEvent<SeparationRequest>) => {
  try {
    const result = await separate(event.data.channels, event.data.base,
      (progress) => self.postMessage({ type: "progress", progress } satisfies WorkerReply));
    const transfer: Transferable[] = [result.karaoke];
    if (result.original) transfer.push(result.original);
    self.postMessage({ type: "result", result } satisfies WorkerReply, { transfer });
  } catch (error) {
    self.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) } satisfies WorkerReply);
  }
};
