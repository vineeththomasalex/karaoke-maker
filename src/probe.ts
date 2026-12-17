export {};
import type { WorkerReply, SeparationResult } from "./separation.worker.ts";

declare global {
  interface Window {
    runModelProbe: () => Promise<unknown>;
    runAudioProbe: (url: string) => Promise<SeparationResult>;
  }
}

window.runModelProbe = () => new Promise((resolve, reject) => {
  const worker = new Worker(new URL("./probe.worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<{ error?: string; result?: unknown; progress?: string }>) => {
    const status = document.getElementById("status");
    if (status) status.textContent = JSON.stringify(event.data, null, 2);
    if (event.data.error) { worker.terminate(); reject(new Error(event.data.error)); }
    else if (event.data.result) { worker.terminate(); resolve(event.data.result); }
  };
  worker.onerror = (event) => { worker.terminate(); reject(new Error(event.message)); };
  worker.postMessage(new URL(import.meta.env.BASE_URL, document.baseURI).href);
});

window.runAudioProbe = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Could not load the probe audio.");
  const context = new OfflineAudioContext(2, 1, 44100);
  const decoded = await context.decodeAudioData(await response.arrayBuffer());
  const channels: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] = [
    new Float32Array(decoded.getChannelData(0)),
    new Float32Array(decoded.getChannelData(decoded.numberOfChannels === 1 ? 0 : 1))
  ];
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./separation.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const data = event.data;
      if (data.type === "error") { worker.terminate(); reject(new Error(data.message)); }
      else if (data.type === "result") { worker.terminate(); resolve(data.result); }
      else {
        const status = document.getElementById("status");
        if (status) status.textContent = JSON.stringify(data.progress);
      }
    };
    worker.onerror = (event) => { worker.terminate(); reject(new Error(event.message)); };
    worker.postMessage({ channels, base: new URL(import.meta.env.BASE_URL, document.baseURI).href },
      channels.map((channel) => channel.buffer));
  });
};
