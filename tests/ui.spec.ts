import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

const baseURL = (process.env.KARAOKE_BASE_URL ?? "http://127.0.0.1:8850/karaoke-maker/").replace(/\/?$/, "/");
const appOrigin = new URL(baseURL).origin;
test.use({ baseURL });
test.beforeEach(async ({ page }) => {
  await page.routeWebSocket((url) => url.host === new URL(baseURL).host, () => {});
});

function wav(seconds = 4, sampleRate = 8000, channels = 1): Buffer {
  return wavFrames(seconds * sampleRate, sampleRate, channels);
}

function wavFrames(frames: number, sampleRate = 44100, channels = 1): Buffer {
  const data = Buffer.alloc(44 + frames * channels * 2);
  data.write("RIFF", 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(channels, 22);
  data.writeUInt32LE(sampleRate, 24);
  data.writeUInt32LE(sampleRate * channels * 2, 28);
  data.writeUInt16LE(channels * 2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(data.length - 44, 40);
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels; channel++)
      data.writeInt16LE(Math.round(4000 * Math.sin(frame * Math.PI * 2 * 220 / sampleRate)), 44 + (frame * channels + channel) * 2);
  }
  return data;
}

const catalog = {
  version: 1,
  songs: [
    { id: "one", title: "First song", artist: "Sample artist", style: "Acoustic", license: "CC BY 4.0", licenseUrl: "https://example.com/license", sourceUrl: "https://example.com/one", aiGenerated: false, duration: 12, original: "samples/one-original.wav", karaoke: "samples/one-karaoke.wav" },
    { id: "two", title: "Second song", artist: "Example creator", style: "Electronic", license: "CC0", sourceUrl: "https://example.com/two", aiGenerated: true, duration: 12, original: "samples/two-original.wav", karaoke: "samples/two-karaoke.wav", note: "An explicitly labelled AI example." }
  ]
};

async function samples(page: Page): Promise<void> {
  await page.route("**/samples/manifest.json", (route) => route.fulfill({ json: catalog }));
  await page.route("**/samples/*.wav", (route) => {
    const body = wav(12);
    const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range || "");
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
    return route.fulfill({
      status: range ? 206 : 200,
      contentType: "audio/wav",
      headers: {
        "Accept-Ranges": "bytes", "Content-Length": String(end - start + 1),
        ...(range ? { "Content-Range": `bytes ${start}-${end}/${body.length}` } : {})
      },
      body: body.subarray(start, end + 1)
    });
  });
}

async function mockWorker(page: Page): Promise<void> {
  await page.addInitScript(() => {
    class TestWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      onmessageerror: ((event: MessageEvent) => void) | null = null;
      terminated = false;
      request?: { channels: Float32Array[]; base: string };
      captured?: (event: MessageEvent) => void;
      constructor() {
        Object.assign(window, { testWorker: this });
      }
      postMessage(value: { channels: Float32Array[]; base: string }, transfer: Transferable[]) {
        this.request = structuredClone(value, { transfer });
        this.captured = this.onmessage ?? undefined;
      }
      terminate() { this.terminated = true; }
      reply(data: unknown, late = false) {
        (late ? this.captured : this.onmessage)?.(new MessageEvent("message", { data }));
      }
    }
    Object.assign(window, { Worker: TestWorker });
  });
}

test("samples are labelled and lazy; native A/B transport stays synchronized", async ({ page }) => {
  await samples(page);
  const audioRequests: string[] = [];
  const modelRequests: string[] = [];
  page.on("request", (request) => {
    if (/samples\/.*\.wav/.test(request.url())) audioRequests.push(request.url());
    if (/\.onnx|\.wasm|separation\.worker/.test(request.url())) modelRequests.push(request.url());
  });
  await page.goto("./");
  await expect(page.locator(".song-card")).toHaveCount(2);
  await expect(page.getByText("AI-generated sample", { exact: true })).toBeVisible();
  await page.locator(".song-card").first().locator("summary").click();
  await expect(page.getByRole("link", { name: "CC BY 4.0" })).toHaveAttribute("href", "https://example.com/license");
  expect(audioRequests).toHaveLength(0);
  expect(modelRequests).toHaveLength(0);

  const first = page.locator(".song-card").filter({ hasText: "First song" });
  const second = page.locator(".song-card").filter({ hasText: "Second song" });
  await first.getByRole("button", { name: "Original", exact: true }).click();
  await expect(first.locator(".player-status")).toContainText("Same position");
  await expect(page.locator("audio")).toHaveCount(2);
  expect(new Set(audioRequests).size).toBe(2);
  const before = await page.locator("audio[controls]").evaluate((audio: HTMLAudioElement) => {
    audio.pause();
    audio.currentTime = 3;
    audio.playbackRate = 1.25;
    audio.volume = 0.4;
    audio.muted = true;
    return audio.src;
  });
  await expect.poll(() => page.locator("audio[hidden]").evaluate((audio: HTMLAudioElement) => ({
    paused: audio.paused, time: audio.currentTime, rate: audio.playbackRate, volume: audio.volume, muted: audio.muted
  }))).toEqual({ paused: true, time: 3, rate: 1.25, volume: 0.4, muted: true });
  await first.getByRole("button", { name: "Karaoke", exact: true }).click();
  await expect(first.getByRole("button", { name: "Karaoke", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(await first.getByRole("button", { name: "Karaoke", exact: true }).evaluate((button) => {
    const luminance = (color: string) => (color.match(/[\d.]+/g) ?? []).slice(0, 3)
      .map(Number).map((value) => {
        const channel = value / 255;
        return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
      }).reduce((sum, channel, index) => sum + channel * [.2126, .7152, .0722][index], 0);
    const style = getComputedStyle(button);
    const foreground = luminance(style.color);
    const background = luminance(style.backgroundColor);
    return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
  })).toBeGreaterThanOrEqual(4.5);
  expect(await page.locator("audio[controls]").evaluate((audio: HTMLAudioElement) => ({ src: audio.src, time: audio.currentTime, paused: audio.paused })))
    .toEqual({ src: before, time: 3, paused: true });
  await page.locator("audio[controls]").evaluate((audio: HTMLAudioElement) => audio.play());
  await expect.poll(() => page.locator("audio[hidden]").evaluate((audio: HTMLAudioElement) => audio.paused)).toBe(false);
  await second.getByRole("button", { name: "Karaoke", exact: true }).click();
  await expect(first.locator("audio")).toHaveCount(0);
  await expect(second.locator(".player-status")).toContainText("Same position");
  await expect(page.locator("audio")).toHaveCount(2);
  await page.getByRole("searchbox", { name: "Find a song" }).fill("First");
  await expect.poll(() => page.locator("audio[controls]").evaluate((audio: HTMLAudioElement) => audio.paused)).toBe(true);
  expect(modelRequests).toHaveLength(0);
});

test("local WAV renders reported worker progress, matched previews and a WAV download", async ({ page }) => {
  await samples(page);
  await mockWorker(page);
  await page.goto("./");
  const expectedFrames = await page.evaluate(async (bytes) => {
    const decoded = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(new Uint8Array(bytes).buffer);
    return Math.min(decoded.length, 44100);
  }, [...wav(1, 48000)]);
  await page.locator("#file-input").setInputFiles({ name: "my-song.wav", mimeType: "audio/wav", buffer: wav(1, 48000) });
  await expect.poll(() => page.evaluate(() => Boolean(Reflect.get(window, "testWorker")?.request))).toBe(true);
  expect(await page.evaluate(() => {
    const request = Reflect.get(window, "testWorker").request;
    return {
      lengths: request.channels.map((channel: Float32Array) => channel.length),
      monoDuplicated: request.channels[0].every((value: number, index: number) => value === request.channels[1][index]),
      base: request.base
    };
  })).toEqual({ lengths: [expectedFrames, expectedFrames], monoDuplicated: true, base: baseURL });
  await page.evaluate(() => Reflect.get(window, "testWorker").reply({ type: "progress", progress: { stage: "model", message: "Downloading model", completed: 25, total: 100 } }));
  await expect(page.locator("progress")).toHaveAttribute("value", "25");
  await expect(page.locator("progress")).toHaveAttribute("max", "100");
  await expect(page.locator("#processing-count")).toHaveText("25%");
  await page.evaluate(() => Reflect.get(window, "testWorker").reply({ type: "progress", progress: { stage: "preparing", message: "Preparing model" } }));
  await expect(page.locator("progress")).not.toHaveAttribute("value");
  await page.evaluate((bytes) => {
    const buffer = new Uint8Array(bytes).buffer;
    Reflect.get(window, "testWorker").reply({
      type: "result",
      result: { karaoke: buffer, original: buffer, duration: 1, frames: 44100, sampleRate: 44100, gain: 0.9, processingMs: 200, elapsedMs: 300 }
    });
  }, [...wav(1, 44100, 2)]);
  const card = page.locator(".song-card").filter({ hasText: "my-song" });
  await expect(card).toBeVisible();
  await expect(card.getByText(/shared headroom/)).toContainText("-0.9 dB");
  await expect(page.locator("#processing")).toBeHidden();
  await expect(page.getByRole("button", { name: "Choose WAV", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => Reflect.get(window, "testWorker").terminated)).toBe(true);
  const link = card.getByRole("link", { name: "Download karaoke WAV" });
  await expect(link).toHaveAttribute("download", "my-song-karaoke.wav");
  expect(await link.evaluate(async (anchor: HTMLAnchorElement) => {
    const result = await fetch(anchor.href);
    const data = await result.arrayBuffer();
    return { type: result.headers.get("content-type"), riff: new TextDecoder().decode(data.slice(0, 4)), length: data.byteLength };
  })).toEqual({ type: "audio/wav", riff: "RIFF", length: wav(1, 44100, 2).byteLength });
  const url = await link.getAttribute("href");
  await card.getByRole("button", { name: /Remove/ }).click();
  await expect(card).toHaveCount(0);
  expect(await page.evaluate(async (url) => {
    try { await fetch(url!); return false; } catch { return true; }
  }, url)).toBe(true);
});

test("44.1 kHz WAV retains integer source frames across duration rounding", async ({ page }) => {
  const sourceFrames = 44109;
  await samples(page);
  await mockWorker(page);
  await page.goto("./");
  await page.locator("#file-input").setInputFiles({
    name: "exact-frames.wav", mimeType: "audio/wav", buffer: wavFrames(sourceFrames)
  });
  await expect.poll(() => page.evaluate(() => Boolean(Reflect.get(window, "testWorker")?.request))).toBe(true);
  expect(await page.evaluate(() => Reflect.get(window, "testWorker").request.channels
    .map((channel: Float32Array) => channel.length))).toEqual([sourceFrames, sourceFrames]);
});

test("cancel terminates work and ignores late replies; another file can be processed", async ({ page }) => {
  await samples(page);
  await mockWorker(page);
  await page.goto("./");
  await page.locator("#file-input").setInputFiles({ name: "cancel.wav", mimeType: "audio/wav", buffer: wav(1) });
  await expect.poll(() => page.evaluate(() => {
    const worker = Reflect.get(window, "testWorker");
    return Boolean(worker?.request && !worker.terminated);
  })).toBe(true);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await page.evaluate(() => Reflect.get(window, "testWorker").terminated)).toBe(true);
  await page.evaluate(() => Reflect.get(window, "testWorker").reply({ type: "error", message: "Late failure" }, true));
  await expect(page.locator("#input-error")).toBeHidden();
  await expect(page.locator("#activity")).toContainText("Cancelled cancel.wav");
  await page.locator("#file-input").setInputFiles({ name: "retry.wav", mimeType: "audio/wav", buffer: wav(1) });
  await expect(page.locator("#processing")).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const worker = Reflect.get(window, "testWorker");
    return Boolean(worker?.request && !worker.terminated);
  })).toBe(true);
  await page.evaluate(() => Reflect.get(window, "testWorker").reply({ type: "error", message: "Model download failed (HTTP 503). Try again when connected." }));
  await expect(page.locator("#input-error")).toContainText("HTTP 503");
  await expect(page.getByRole("button", { name: "Choose WAV", exact: true })).toBeEnabled();
});

test("invalid or ten-minute WAVs fail before a worker is created", async ({ page }) => {
  await samples(page);
  await mockWorker(page);
  await page.goto("./");
  await page.locator("#file-input").setInputFiles({ name: "bad.wav", mimeType: "audio/wav", buffer: Buffer.from("not audio") });
  await expect(page.locator("#input-error")).toContainText("too short");
  expect(await page.evaluate(() => Reflect.get(window, "testWorker"))).toBeUndefined();
  await page.locator("#file-input").setInputFiles({ name: "ten-minutes.wav", mimeType: "audio/wav", buffer: wav(600) });
  await expect(page.locator("#input-error")).toContainText("shorter than 10 minutes");
  expect(await page.evaluate(() => Reflect.get(window, "testWorker"))).toBeUndefined();
  await expect(page.locator(".song-card")).toHaveCount(2);
});

test("a failed catalog is explicit and recoverable without blocking local input", async ({ page }) => {
  let attempts = 0;
  await page.route("**/samples/manifest.json", (route) => ++attempts === 1
    ? route.fulfill({ status: 503, body: "Unavailable" }) : route.fulfill({ json: catalog }));
  await page.goto("./");
  await expect(page.locator("#catalog-error")).toContainText("HTTP 503");
  await expect(page.getByRole("button", { name: "Choose WAV", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Retry samples" }).click();
  await expect(page.locator(".song-card")).toHaveCount(2);
  await expect(page.locator("#catalog-error")).toBeHidden();
});

test("dark studio preserves privacy, disclosures and reduced-motion behavior", async ({ page }) => {
  await samples(page);
  await page.route("**/samples/manifest.json", (route) => route.fulfill({
    json: { ...catalog, songs: [catalog.songs[0], {
      ...catalog.songs[1], style: "Instrumental control",
      note: "Instrumental control / little vocal detected. This pair is not evidence of vocal-removal quality."
    }] }
  }));
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("./");
  await expect(page.locator(".upload-description")).toContainText("Your audio stays on your device.");
  await expect(page.locator(".upload-description")).toContainText("Your files are never uploaded.");
  await expect(page.locator("#theme-toggle")).toHaveCount(0);
  expect(await page.locator("html").evaluate((node) => getComputedStyle(node).colorScheme)).toBe("dark");
  const first = page.locator(".song-card").first();
  const details = first.locator("details");
  await expect(details).not.toHaveAttribute("open");
  await expect(page.getByText("AI-generated sample", { exact: true })).toBeVisible();
  await expect(page.getByText("Instrumental control / not a vocal-removal demo", { exact: true })).toBeVisible();
  await details.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(details).toHaveAttribute("open", "");
  await expect(details.getByRole("link", { name: "Source", exact: true })).toBeVisible();
  await expect(details.getByText("Compressed listening previews, not lossless WAV originals.")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(details).not.toHaveAttribute("open");
  await first.getByRole("button", { name: "Original", exact: true }).click();
  await expect(first).toHaveClass(/playing/);
  expect(await first.locator(".record-disc").evaluate((node) => getComputedStyle(node).animationName)).toBe("none");
  await page.locator("audio[controls]").evaluate((audio: HTMLAudioElement) => audio.pause());
  await expect(first).not.toHaveClass(/playing/);
  await expect(first.locator(".player-mode")).toHaveText("Paused / Original");
  const background = await page.locator("html").evaluate((node) => getComputedStyle(node).backgroundColor);
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await page.locator("html").evaluate((node) => getComputedStyle(node).backgroundColor)).toBe(background);
});

test("desktop and mobile layouts retain visible controls without horizontal overflow", async ({ page }, testInfo) => {
  await page.goto("./");
  await expect(page.locator(".song-card").first()).toBeVisible();
  for (const [width, height, scheme] of [[1440, 1000, "light"], [390, 844, "light"], [390, 844, "dark"], [320, 740, "light"]] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    expect(await page.locator("html").evaluate((node) => getComputedStyle(node).colorScheme)).toBe("dark");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByRole("button", { name: "Choose WAV", exact: true })).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Find a song" })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`songs-${width}-os-${scheme}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  const first = page.locator(".song-card").first();
  await first.getByRole("button", { name: "Karaoke", exact: true }).click();
  await expect(first.locator(".player-status")).toContainText("Same position");
  await page.screenshot({ path: testInfo.outputPath("studio-active-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await first.screenshot({ path: testInfo.outputPath("studio-active-mobile.png") });
});

test("real worker processes the reference WAV locally, cancels and retries", async ({ page, context }, testInfo) => {
  test.skip(process.env.KARAOKE_REAL_INFERENCE !== "1", "Opt in with KARAOKE_REAL_INFERENCE=1; this runs the real CPU model.");
  test.setTimeout(480000);
  const fixture = fileURLToPath(new URL("./fixtures/reference-input.wav", import.meta.url));
  const requests: { url: string; method: string; bodyBytes: number }[] = [];
  const workers: string[] = [];
  context.on("request", (request) => requests.push({
    url: request.url(), method: request.method(), bodyBytes: request.postDataBuffer()?.byteLength ?? 0
  }));
  page.on("worker", (worker) => workers.push(worker.url()));
  await page.goto("./");
  await page.evaluate(() => {
    const section = document.getElementById("processing")!;
    const progress = document.getElementById("processing-progress") as HTMLProgressElement;
    const history: { stage: string; message: string; value: number | null; max: number }[] = [];
    Reflect.set(window, "realProgress", history);
    const observer = new MutationObserver(() => {
      if (section.hidden) return;
      const state = {
        stage: document.getElementById("processing-title")!.textContent ?? "",
        message: document.getElementById("processing-message")!.textContent ?? "",
        value: progress.hasAttribute("value") ? progress.value : null,
        max: progress.max
      };
      if (JSON.stringify(history.at(-1)) !== JSON.stringify(state)) history.push(state);
    });
    observer.observe(section, { childList: true, subtree: true, attributes: true, characterData: true });
  });
  const resultCard = page.locator(".song-card").filter({ hasText: "reference-input" });
  async function waitForResult() {
    await page.waitForFunction(() => {
      const error = document.getElementById("input-error")!;
      const activity = document.getElementById("activity")!;
      return !error.hidden || (!activity.hidden && activity.textContent?.includes("reference-input is ready"));
    }, undefined, { timeout: 180000 });
    await expect(page.locator("#input-error")).toBeHidden();
    await expect(resultCard).toHaveCount(1);
    await expect.poll(() => page.workers().length).toBe(0);
    return resultCard.getByRole("link", { name: "Download karaoke WAV" }).evaluate(async (link: HTMLAnchorElement) => {
      const response = await fetch(link.href);
      const bytes = await response.arrayBuffer();
      const view = new DataView(bytes);
      const frames = view.getUint32(40, true) / view.getUint16(32, true);
      const sampleRate = view.getUint32(24, true);
      return {
        type: response.headers.get("content-type"),
        riff: new TextDecoder().decode(bytes.slice(0, 4)),
        format: view.getUint16(20, true), channels: view.getUint16(22, true),
        bits: view.getUint16(34, true), bytes: bytes.byteLength, frames, sampleRate,
        duration: frames / sampleRate, name: link.download
      };
    });
  }
  try {
    expect(requests.some((request) => /\.onnx|\.wasm|separation\.worker/.test(request.url))).toBe(false);
    await page.locator("#file-input").setInputFiles(fixture);
    await expect(page.locator("#processing")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("studio-real-processing.png"), fullPage: true });
    const first = await waitForResult();
    expect(first).toMatchObject({
      type: "audio/wav", riff: "RIFF", format: 1, channels: 2, bits: 16,
      sampleRate: 44100, name: "reference-input-karaoke.wav"
    });
    expect(first.duration).toBeCloseTo(15, 4);
    expect(first.bytes).toBe(44 + first.frames * 4);
    await expect(resultCard.locator(".player-status")).toContainText("Same position");
    const stages = await page.evaluate(() => Reflect.get(window, "realProgress") as {
      stage: string; message: string; value: number | null; max: number
    }[]);
    expect(stages.some((stage) => stage.stage === "Loading AI models" && stage.value !== null && stage.max > 0)).toBe(true);
    expect(stages.some((stage) => stage.stage === "Preparing AI models" && stage.value === null)).toBe(true);
    expect(stages.some((stage) => stage.stage === "Separating vocals" && stage.value !== null && stage.value > 0 && stage.value < stage.max)).toBe(true);
    expect(stages.some((stage) => stage.stage === "Preparing your download")).toBe(true);
    await resultCard.getByRole("button", { name: /Remove/ }).click();

    await page.locator("#file-input").setInputFiles(fixture);
    await page.waitForFunction(() => {
      const progress = document.getElementById("processing-progress") as HTMLProgressElement;
      return document.getElementById("processing-title")!.textContent === "Separating vocals" &&
        progress.hasAttribute("value") && progress.value > 0 && progress.value < progress.max;
    }, undefined, { timeout: 180000 });
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.locator("#activity")).toContainText("Cancelled reference-input.wav");
    await expect(page.locator("#processing")).toBeHidden();
    await expect(resultCard).toHaveCount(0);
    await expect.poll(() => page.workers().length).toBe(0);

    await page.locator("#file-input").setInputFiles(fixture);
    const retried = await waitForResult();
    expect(retried.duration).toBeCloseTo(15, 4);
    expect(retried.bytes).toBe(first.bytes);
    expect(workers).toHaveLength(3);
    expect(workers.every((url) => url.includes("separation.worker"))).toBe(true);
    expect(requests.filter((request) => request.bodyBytes > 0 || !["GET", "HEAD"].includes(request.method))).toEqual([]);
    expect(requests.filter((request) => !request.url.startsWith(`${appOrigin}/`) &&
      !request.url.startsWith(`blob:${appOrigin}/`))).toEqual([]);
    console.log(JSON.stringify({ first, retried, realWorkers: workers.length, outgoingHttpBodies: 0 }));
  } finally {
    const stages = await page.evaluate(() => Reflect.get(window, "realProgress")).catch(() => undefined);
    await testInfo.attach("real-inference-observations", {
      body: Buffer.from(JSON.stringify({ requests, workers, stages }, null, 2)), contentType: "application/json"
    });
  }
});
