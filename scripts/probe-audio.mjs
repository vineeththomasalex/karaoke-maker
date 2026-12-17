import { chromium } from "@playwright/test";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { spawn } from "node:child_process";

const input = resolve(process.argv[2] || "tests/fixtures/reference-input.wav");
const referencePath = resolve(process.argv[3] || "tests/fixtures/native-reference/instrumental.wav");
const outputName = process.argv[4] || "audio-probe";
await mkdir("probe-results", { recursive: true });
const server = await chromium.launchServer({ channel: "msedge", headless: true, args: ["--disable-gpu"] });
const browser = await chromium.connect(server.wsEndpoint());
const memoryFile = resolve(`probe-results/${outputName}-memory.json`);
const sampler = spawn("powershell.exe", [
  "-NoProfile", "-File", resolve("scripts/measure-browser-memory.ps1"),
  "-RootProcessId", String(server.process().pid), "-OutputPath", memoryFile
], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
let samplerError = "";
sampler.stderr.on("data", (data) => { samplerError += data.toString(); });
const samplerDone = new Promise((resolve, reject) => {
  sampler.on("error", reject);
  sampler.on("exit", (code) => code === 0 ? resolve() : reject(new Error(samplerError || "Memory sampler failed.")));
});
try {
  const page = await browser.newPage();
  // Other coordinated work may update the dev tree while the inference check runs.
  await page.routeWebSocket(/127\.0\.0\.1:8850/, () => {});
  const requests = [];
  page.on("request", (request) => requests.push({ method: request.method(), url: request.url(), body: request.postData() }));
  await page.goto("http://127.0.0.1:8850/karaoke-maker/probe.html");
  await page.waitForFunction(() => typeof window.runAudioProbe === "function");
  const downloadReady = page.waitForEvent("download", { timeout: 600000 });
  const result = await page.evaluate(async (url) => {
    const { karaoke, original, ...metrics } = await window.runAudioProbe(url);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([karaoke], { type: "audio/wav" }));
    link.download = "browser-result.wav";
    link.click();
    return { metrics, downloadUrl: link.href, hasAdjustedOriginal: Boolean(original) };
  }, `http://127.0.0.1:8850/karaoke-maker/@fs/${input.replaceAll("\\", "/")}`);
  const downloaded = await downloadReady;
  await downloaded.saveAs(`probe-results/${outputName}.wav`);
  await page.evaluate((url) => URL.revokeObjectURL(url), result.downloadUrl);
  const generated = await readFile(`probe-results/${outputName}.wav`);
  const reference = await readFile(referencePath);
  function pcm(bytes) {
    if (bytes.toString("ascii", 0, 4) !== "RIFF") throw new Error("Not a WAV.");
    let offset = 12;
    let format;
    while (offset + 8 <= bytes.length) {
      const name = bytes.toString("ascii", offset, offset + 4);
      const length = bytes.readUInt32LE(offset + 4);
      if (name === "fmt ") format = {
        channels: bytes.readUInt16LE(offset + 10),
        rate: bytes.readUInt32LE(offset + 12),
        bits: bytes.readUInt16LE(offset + 22)
      };
      if (name === "data") return { format, values: bytes.subarray(offset + 8, offset + 8 + length) };
      offset += 8 + length + length % 2;
    }
    throw new Error("No PCM data.");
  }
  const a = pcm(reference), b = pcm(generated);
  if (JSON.stringify(a.format) !== JSON.stringify(b.format) || a.values.length !== b.values.length)
    throw new Error("Browser and native audio shapes differ.");
  let referenceEnergy = 0, errorEnergy = 0, maximumError = 0;
  for (let offset = 0; offset < a.values.length; offset += 2) {
    const expected = a.values.readInt16LE(offset);
    const actual = b.values.readInt16LE(offset);
    referenceEnergy += expected * expected;
    errorEnergy += (expected - actual) ** 2;
    maximumError = Math.max(maximumError, Math.abs(expected - actual));
  }
  const normalizedRmsError = Math.sqrt(errorEnergy / Math.max(referenceEnergy, 1));
  const summary = {
    ...result.metrics,
    normalizedRmsError,
    maximumAbsoluteError: maximumError / 32768,
    hasAdjustedOriginal: result.hasAdjustedOriginal,
    externalRequests: requests.filter((request) => /^https?:/.test(request.url) && !request.url.startsWith("http://127.0.0.1:8850/")),
    nonGetRequests: requests.filter((request) => request.method !== "GET" || request.body !== null)
  };
  await writeFile(`probe-results/${outputName}.json`, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  if (normalizedRmsError > 0.01) throw new Error("Browser output exceeds the 1% native-reference RMS tolerance.");
  if (summary.externalRequests.length || summary.nonGetRequests.length) throw new Error("Unexpected network request.");
} finally {
  await browser.close();
  await server.close();
  await samplerDone;
  console.log("Browser memory:", await readFile(memoryFile, "utf8"));
}
