import "./style.css";
import { PairedAudioPlayer } from "./audio-player.ts";
import type { AudioPair, ListeningMode, PlayerState } from "./audio-player.ts";
import type { SampleCatalog, SampleSong } from "./catalog.ts";
import type { SeparationRequest, SeparationResult, WorkerReply } from "./separation.worker.ts";
import { inspectWav, MAX_DURATION_SECONDS } from "./wav.ts";

function element<T extends HTMLElement>(id: string, type: { new(): T }): T {
  const found = document.getElementById(id);
  if (!(found instanceof type)) throw new Error(`Missing interface element: ${id}`);
  return found;
}

const base = new URL(import.meta.env.BASE_URL, document.baseURI).href;
const list = element("songs", HTMLUListElement);
const search = element("search", HTMLInputElement);
const choose = element("choose-file", HTMLButtonElement);
const fileInput = element("file-input", HTMLInputElement);
const dropZone = element("drop-zone", HTMLElement);
const processing = element("processing", HTMLElement);
const progress = element("processing-progress", HTMLProgressElement);
const inputError = element("input-error", HTMLDivElement);
const activity = element("activity", HTMLParagraphElement);
interface Song extends AudioPair {
  duration: number;
  artist: string;
  style: string;
  sample?: SampleSong;
  downloadName: string;
  note?: string;
  ownedUrls: string[];
}

interface SongCard {
  song: Song;
  item: HTMLLIElement;
  original: HTMLButtonElement;
  karaoke: HTMLButtonElement;
  playerSlot: HTMLDivElement;
}

interface ProcessingJob {
  file: File;
  worker?: Worker;
}

const cards = new Map<string, SongCard>();
let currentState: PlayerState | undefined;
let job: ProcessingJob | undefined;
let catalogLoading = false;
let localId = 0;
const player = new PairedAudioPlayer(updatePlayer);

function text<K extends keyof HTMLElementTagNameMap>(tag: K, value: string, className = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  return node;
}

function formatDuration(seconds: number): string {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function announce(message: string): void {
  activity.textContent = message;
  activity.hidden = false;
}

function showInputError(message: string): void {
  inputError.textContent = message;
  inputError.hidden = false;
}

function updatePlayer(state: PlayerState): void {
  currentState = state;
  for (const card of cards.values()) {
    const selected = card.song.id === state.id;
    card.item.classList.toggle("selected", selected);
    card.item.classList.toggle("playing", selected && state.playing && state.ready);
    card.original.setAttribute("aria-pressed", String(selected && state.mode === "original"));
    card.karaoke.setAttribute("aria-pressed", String(selected && state.mode === "karaoke"));
    card.karaoke.disabled = selected && !state.ready && state.mode !== "karaoke";
  }
}

function listen(card: SongCard, mode: ListeningMode, autoplay = true): void {
  if (currentState?.id === card.song.id) {
    player.listen(mode);
    return;
  }
  player.select(card.song, mode, autoplay);
  card.playerSlot.append(player.element);
}

function externalLink(label: string, href: string): HTMLAnchorElement {
  const link = text("a", label);
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function addSong(song: Song, prepend = false): SongCard {
  const item = document.createElement("li");
  item.className = "song-card";
  item.dataset.songId = song.id;
  const article = document.createElement("article");
  article.setAttribute("aria-labelledby", `title-${song.id}`);
  const header = text("div", "", "song-heading");
  const sleeve = text("div", "", "record-sleeve");
  sleeve.setAttribute("aria-hidden", "true");
  sleeve.dataset.tone = String(cards.size % 4);
  const disc = text("span", "", "record-disc");
  disc.append(text("span", "", "record-center"));
  sleeve.append(disc);
  const identity = text("div", "", "song-identity");
  const title = text("h3", song.title);
  title.id = `title-${song.id}`;
  identity.append(title, text("p", song.artist, "song-artist"));
  const meta = text("p", "", "song-meta");
  const kind = text("span", song.sample
    ? song.sample.aiGenerated ? "AI-generated sample" : "Artist recording" : "Your song", "song-kind");
  if (song.sample?.aiGenerated) kind.classList.add("ai-label");
  meta.append(kind, text("span", formatDuration(song.duration), "song-duration"));
  identity.append(meta);
  header.append(sleeve, identity);
  const controls = text("div", "", "song-actions");
  const toggle = text("div", "", "listening-switch");
  toggle.setAttribute("role", "group");
  toggle.setAttribute("aria-label", `Listen to ${song.title}`);
  const original = text("button", "Original");
  const karaoke = text("button", "Karaoke");
  for (const button of [original, karaoke]) {
    button.type = "button";
    button.setAttribute("aria-pressed", "false");
  }
  for (const [button, letter] of [[original, "A"], [karaoke, "B"]] as const) {
    const key = text("span", letter, "mode-key");
    key.setAttribute("aria-hidden", "true");
    button.prepend(key);
  }
  toggle.append(original, karaoke);
  const download = text("a", song.sample ? "Download preview" : "Download WAV", "download-link");
  download.setAttribute("aria-label", song.sample ? "Download karaoke preview" : "Download karaoke WAV");
  download.title = song.sample ? "Download the compressed karaoke preview" : "Download your karaoke WAV";
  download.href = song.karaoke;
  download.download = song.downloadName;
  controls.append(toggle, download);
  const playerSlot = text("div", "", "player-slot");
  article.append(header, controls, playerSlot);
  if (song.sample) {
    if (/\binstrumental control\b/i.test(`${song.style} ${song.note ?? ""}`))
      article.append(text("p", "Instrumental control / not a vocal-removal demo", "control-warning"));
    const details = document.createElement("details");
    details.className = "song-details";
    details.append(text("summary", "Source, license & track details"));
    const credits = text("p", "", "song-credits");
    credits.append(externalLink("Source", song.sample.sourceUrl), document.createTextNode(" / "));
    if (song.sample.licenseUrl) credits.append(externalLink(song.sample.license, song.sample.licenseUrl));
    else credits.append(document.createTextNode(song.sample.license));
    details.append(credits, text("p", song.style, "song-note"));
    details.append(text("p", "Compressed listening previews, not lossless WAV originals.", "song-note"));
    if (song.note) details.append(text("p", song.note, "song-note"));
    article.append(details);
  } else {
    const footer = text("div", "", "local-footer");
    const remove = text("button", "Remove", "text-button");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove ${song.title} from this tab`);
    remove.addEventListener("click", () => {
      if (currentState?.id === song.id) player.clear();
      item.remove();
      cards.delete(song.id);
      for (const url of song.ownedUrls) URL.revokeObjectURL(url);
      filterSongs();
      choose.focus();
      announce(`Removed ${song.title} from this tab. Your source file is unchanged.`);
    });
    footer.append(text("span", "Only in this tab / WAV export", "song-note"), remove);
    article.append(footer);
  }
  if (!song.sample && song.note) article.append(text("p", song.note, "song-note"));
  item.append(article);
  const card = { song, item, original, karaoke, playerSlot };
  cards.set(song.id, card);
  original.addEventListener("click", () => listen(card, "original"));
  karaoke.addEventListener("click", () => listen(card, "karaoke"));
  if (prepend) list.prepend(item);
  else list.append(item);
  filterSongs();
  return card;
}

function filterSongs(): void {
  const query = search.value.trim().toLocaleLowerCase();
  let matches = 0;
  for (const card of cards.values()) {
    const match = `${card.song.title} ${card.song.artist} ${card.song.style}`.toLocaleLowerCase().includes(query);
    card.item.hidden = !match;
    if (match) matches++;
  }
  element("song-count", HTMLSpanElement).textContent = query ? `${matches} of ${cards.size}` : String(cards.size);
  element("no-matches", HTMLParagraphElement).hidden = cards.size === 0 || matches > 0;
  // Never leave audio playing invisibly behind a search filter.
  if (currentState?.id && cards.get(currentState.id)?.item.hidden) player.audio.pause();
}

function safeWebUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try { return ["https:", "http:"].includes(new URL(value).protocol); }
  catch { return false; }
}

function assetUrl(path: string): string {
  const url = new URL(path, base);
  if (!url.href.startsWith(base) || !["https:", "http:"].includes(url.protocol))
    throw new Error("A sample has an invalid audio URL.");
  return url.href;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredText(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`A sample is missing its ${key}.`);
  return value;
}

function parseCatalog(value: unknown): SampleCatalog {
  if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1 ||
    !("songs" in value) || !Array.isArray(value.songs)) throw new Error("The sample catalog has an unsupported format.");
  const ids = new Set<string>();
  const songs = value.songs.map((song: unknown): SampleSong => {
    if (!isRecord(song)) throw new Error("The sample catalog contains an invalid song.");
    if (!safeWebUrl(song.sourceUrl) ||
      (song.licenseUrl !== undefined && !safeWebUrl(song.licenseUrl)) ||
      typeof song.aiGenerated !== "boolean" ||
      typeof song.duration !== "number" || !Number.isFinite(song.duration) || song.duration <= 0 ||
      (song.note !== undefined && typeof song.note !== "string"))
      throw new Error("A sample has invalid metadata.");
    const sample: SampleSong = {
      id: requiredText(song, "id"), title: requiredText(song, "title"), artist: requiredText(song, "artist"),
      style: requiredText(song, "style"), license: requiredText(song, "license"),
      original: requiredText(song, "original"), karaoke: requiredText(song, "karaoke"),
      sourceUrl: song.sourceUrl, licenseUrl: song.licenseUrl, aiGenerated: song.aiGenerated,
      duration: song.duration, note: song.note
    };
    if (ids.has(sample.id)) throw new Error("The sample catalog contains duplicate song IDs.");
    ids.add(sample.id);
    assetUrl(sample.original);
    assetUrl(sample.karaoke);
    return sample;
  });
  return { version: 1, songs };
}

async function loadCatalog(): Promise<void> {
  if (catalogLoading) return;
  catalogLoading = true;
  const catalogError = element("catalog-error", HTMLDivElement);
  const status = element("catalog-status", HTMLParagraphElement);
  const retry = element("retry-catalog", HTMLButtonElement);
  retry.disabled = true;
  catalogError.hidden = true;
  status.hidden = false;
  status.textContent = "Loading ready-to-listen samples...";
  try {
    const response = await fetch(new URL("samples/manifest.json", base), {
      cache: "no-store",
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error(`The sample catalog returned HTTP ${response.status}.`);
    const catalog = parseCatalog(await response.json());
    for (const sample of catalog.songs) {
      const id = `sample-${sample.id}`;
      if (cards.has(id)) continue;
      addSong({
        ...sample, id, sample, original: assetUrl(sample.original), karaoke: assetUrl(sample.karaoke),
        downloadName: sample.karaoke.split("/").pop() || "karaoke-preview",
        ownedUrls: []
      });
    }
    status.textContent = "No samples are available yet. Choose a WAV to make your own karaoke version.";
    status.hidden = catalog.songs.length > 0;
  } catch (error) {
    status.hidden = true;
    element("catalog-error-message", HTMLSpanElement).textContent =
      `Samples could not load. ${error instanceof Error ? error.message : String(error)} You can still process your own WAV.`;
    catalogError.hidden = false;
  } finally {
    catalogLoading = false;
    retry.disabled = false;
  }
}

function stopWorker(active: ProcessingJob): void {
  if (!active.worker) return;
  active.worker.onmessage = null;
  active.worker.onerror = null;
  active.worker.onmessageerror = null;
  active.worker.terminate();
  active.worker = undefined;
}

function finishJob(active: ProcessingJob): void {
  stopWorker(active);
  if (job !== active) return;
  job = undefined;
  choose.disabled = false;
  dropZone.removeAttribute("aria-busy");
  processing.hidden = true;
}

function failJob(active: ProcessingJob, message: string): void {
  if (job !== active) return;
  finishJob(active);
  showInputError(`Could not process "${active.file.name}". ${message} Your source file is unchanged.`);
  choose.focus();
}

function updateProgress(stage: string, message: string, completed?: number, total?: number): void {
  element("processing-title", HTMLHeadingElement).textContent = stage;
  const label = element("processing-message", HTMLSpanElement);
  if (label.textContent !== message) label.textContent = message;
  const count = element("processing-count", HTMLSpanElement);
  if (completed !== undefined && total !== undefined && Number.isFinite(completed) && Number.isFinite(total) &&
    completed >= 0 && total > 0 && completed <= total) {
    progress.max = total;
    progress.value = completed;
    count.textContent = `${Math.floor(completed / total * 100)}%`;
    progress.setAttribute("aria-valuetext", `${message}: ${completed} of ${total}`);
  } else {
    progress.removeAttribute("value");
    progress.removeAttribute("aria-valuetext");
    count.textContent = "";
  }
}

function resultReady(active: ProcessingJob, result: SeparationResult): void {
  if (job !== active) return;
  const original = URL.createObjectURL(result.original
    ? new Blob([result.original], { type: "audio/wav" }) : active.file);
  const karaoke = URL.createObjectURL(new Blob([result.karaoke], { type: "audio/wav" }));
  const title = active.file.name.replace(/\.wav$/i, "");
  const note = result.gain !== 1
    ? `Both previews use shared headroom (${(20 * Math.log10(result.gain)).toFixed(1)} dB) to prevent clipping. Your source file is unchanged.`
    : undefined;
  finishJob(active);
  search.value = "";
  const card = addSong({
    id: `local-${++localId}`, title, artist: "Local WAV", style: "Processed in this browser",
    duration: result.duration, original, karaoke, note,
    downloadName: `${title}-karaoke.wav`, ownedUrls: [original, karaoke]
  }, true);
  // Select without autoplay: finishing a background job must not interrupt another song.
  if (!currentState?.playing) listen(card, "karaoke", false);
  announce(`${title} is ready. Download the karaoke WAV to keep it.`);
  card.karaoke.focus({ preventScroll: true });
}

async function processFile(file: File): Promise<void> {
  if (job) {
    showInputError("One song is already processing. Cancel it or wait for it to finish before choosing another.");
    return;
  }
  inputError.hidden = true;
  activity.hidden = true;
  if (!/\.wav$/i.test(file.name)) {
    showInputError("Choose a WAV file. MP3 and other formats are not supported for processing.");
    return;
  }
  const active: ProcessingJob = { file };
  job = active;
  choose.disabled = true;
  dropZone.setAttribute("aria-busy", "true");
  processing.hidden = false;
  element("processing-file", HTMLParagraphElement).textContent = file.name;
  updateProgress("Checking your WAV", "Reading the audio format and duration...");
  try {
    const info = await inspectWav(file);
    if (job !== active) return;
    updateProgress("Preparing your song", "Decoding audio locally at 44.1 kHz...");
    const context = new OfflineAudioContext(2, 1, 44100);
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    if (job !== active) return;
    const frames = Math.min(decoded.length, Math.floor(info.frames * 44100 / info.sampleRate), 44100 * MAX_DURATION_SECONDS - 1);
    if (frames < 1) throw new Error("The decoded WAV contains no audio frames.");
    const channels: SeparationRequest["channels"] = [
      new Float32Array(decoded.getChannelData(0).subarray(0, frames)),
      new Float32Array(decoded.getChannelData(decoded.numberOfChannels === 1 ? 0 : 1).subarray(0, frames))
    ];
    updateProgress("Starting local processing", "Loading the processing worker...");
    const worker = new Worker(new URL("./separation.worker.ts", import.meta.url), { type: "module" });
    active.worker = worker;
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      if (job !== active) return;
      const reply = event.data;
      if (reply.type === "progress") {
        const titles = { model: "Loading AI models", preparing: "Preparing AI models", separating: "Separating vocals", encoding: "Preparing your download" };
        updateProgress(titles[reply.progress.stage], reply.progress.message, reply.progress.completed, reply.progress.total);
      } else if (reply.type === "result") resultReady(active, reply.result);
      else if (reply.type === "error") failJob(active, reply.message);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      failJob(active, event.message || "The processing worker stopped unexpectedly. Try a shorter WAV or reload the page.");
    };
    worker.onmessageerror = () => failJob(active, "The browser could not read the processing result. Reload the page and try again.");
    worker.postMessage({ channels, base } satisfies SeparationRequest, channels.map((channel) => channel.buffer));
  } catch (error) {
    failJob(active, error instanceof Error ? error.message : String(error));
  }
}

function acceptFiles(files: FileList | null): void {
  if (!files?.length) return;
  if (files.length !== 1) {
    showInputError("Choose one WAV at a time. No files were added.");
    return;
  }
  void processFile(files[0]);
}

choose.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  acceptFiles(fileInput.files);
  fileInput.value = "";
});
element("cancel", HTMLButtonElement).addEventListener("click", () => {
  if (!job) return;
  const active = job;
  finishJob(active);
  announce(`Cancelled ${active.file.name}. No result was saved; your source file is unchanged.`);
  choose.focus();
});
let dragDepth = 0;
dropZone.addEventListener("dragenter", (event) => {
  event.preventDefault();
  dragDepth++;
  dropZone.classList.add("drag-over");
});
dropZone.addEventListener("dragover", (event) => {
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = job ? "none" : "copy";
});
dropZone.addEventListener("dragleave", () => {
  if (--dragDepth <= 0) dropZone.classList.remove("drag-over");
});
dropZone.addEventListener("drop", (event) => {
  event.preventDefault();
  dragDepth = 0;
  dropZone.classList.remove("drag-over");
  acceptFiles(event.dataTransfer?.files ?? null);
});
// Dropping audio outside the target must not navigate away and discard tab-only results.
for (const event of ["dragover", "drop"]) {
  window.addEventListener(event, (event) => event.preventDefault());
}
search.addEventListener("input", filterSongs);
element("retry-catalog", HTMLButtonElement).addEventListener("click", () => void loadCatalog());
window.addEventListener("pagehide", (event) => {
  if (event.persisted) return;
  if (job) stopWorker(job);
  player.destroy();
  for (const card of cards.values()) for (const url of card.song.ownedUrls) URL.revokeObjectURL(url);
});
void loadCatalog();
