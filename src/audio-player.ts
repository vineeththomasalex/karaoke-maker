export type ListeningMode = "original" | "karaoke";

export interface AudioPair {
  id: string;
  title: string;
  original: string;
  karaoke: string;
}

export interface PlayerState {
  id: string | null;
  mode: ListeningMode;
  ready: boolean;
  playing: boolean;
  message: string;
  error: boolean;
}

export class PairedAudioPlayer {
  readonly element = document.createElement("div");
  readonly audio = document.createElement("audio");
  readonly comparisonAudio = document.createElement("audio");
  private readonly status = document.createElement("p");
  private readonly retry = document.createElement("button");
  private readonly modeLabel = document.createElement("span");
  private graph?: { context: AudioContext; original: GainNode; karaoke: GainNode };
  private pair: AudioPair | null = null;
  private mode: ListeningMode = "original";
  private generation = 0;
  private comparisonStarting = false;
  private issue = "";
  private originalIssue = "";
  private syncing = false;

  constructor(private readonly onChange: (state: PlayerState) => void) {
    this.element.className = "song-player";
    this.audio.controls = true;
    this.audio.preload = "auto";
    this.audio.setAttribute("aria-label", "Selected song playback");
    this.comparisonAudio.preload = "auto";
    this.comparisonAudio.hidden = true;
    this.comparisonAudio.setAttribute("aria-hidden", "true");
    this.status.className = "player-status";
    this.status.setAttribute("role", "status");
    this.retry.className = "button";
    this.retry.type = "button";
    this.retry.textContent = "Reload audio";
    this.retry.hidden = true;
    const heading = document.createElement("div");
    heading.className = "player-heading";
    this.modeLabel.className = "player-mode";
    const hint = document.createElement("span");
    hint.className = "player-hint";
    hint.textContent = "One song. Two perspectives.";
    heading.append(this.modeLabel, hint);
    this.element.append(heading, this.audio, this.comparisonAudio, this.status, this.retry);
    this.retry.addEventListener("click", () => {
      if (this.pair) this.select(this.pair, this.mode, false);
    });

    this.audio.addEventListener("play", () => {
      if (!this.audio.error) this.originalIssue = "";
      void this.resumeGraph();
      this.sync();
    });
    for (const event of ["pause", "ended"]) {
      this.audio.addEventListener(event, () => {
        if (this.audio.paused || this.audio.ended) this.comparisonAudio.pause();
        this.update();
      });
    }
    this.audio.addEventListener("seeking", () => {
      this.comparisonAudio.pause();
      if (Number.isFinite(this.comparisonAudio.duration)) this.comparisonAudio.currentTime = this.audio.currentTime;
      this.update();
    });
    this.audio.addEventListener("ratechange", () => {
      this.comparisonAudio.playbackRate = this.audio.playbackRate;
    });
    this.audio.addEventListener("volumechange", () => {
      this.comparisonAudio.volume = this.audio.volume;
      this.comparisonAudio.muted = this.audio.muted;
    });
    for (const event of ["loadedmetadata", "seeked", "canplay", "timeupdate", "playing", "waiting"]) {
      this.audio.addEventListener(event, () => this.sync());
      this.comparisonAudio.addEventListener(event, () => this.sync());
    }
    this.audio.addEventListener("error", () => {
      if (!this.pair || !this.audio.getAttribute("src")) return;
      this.originalIssue = "The original could not load. Reload audio to retry, or choose another song.";
      this.audio.pause();
      this.comparisonAudio.pause();
      this.update();
    });
    this.comparisonAudio.addEventListener("error", () => {
      if (!this.pair || !this.comparisonAudio.getAttribute("src")) return;
      this.issue = "The karaoke preview could not load. Reload audio to retry. The original is still available.";
      if (this.mode === "karaoke") this.audio.pause();
      this.update();
    });
  }

  select(pair: AudioPair, mode: ListeningMode = "original", autoplay = true): void {
    this.clear();
    this.pair = pair;
    this.mode = mode;
    this.audio.setAttribute("aria-label", `Playback for ${pair.title}`);
    try {
      this.ensureGraph();
    } catch (error) {
      this.originalIssue = `Audio output could not start: ${error instanceof Error ? error.message : String(error)}. Try a current browser.`;
      this.update();
      return;
    }
    this.route(true);
    this.comparisonAudio.volume = this.audio.volume;
    this.comparisonAudio.muted = this.audio.muted;
    this.comparisonAudio.playbackRate = this.audio.playbackRate;
    this.audio.src = pair.original;
    this.comparisonAudio.src = pair.karaoke;
    this.audio.load();
    this.comparisonAudio.load();
    this.update();
    if (autoplay) {
      const generation = this.generation;
      void this.resumeGraph();
      void this.audio.play().catch((error: unknown) => this.playError(error, generation));
    }
  }

  listen(mode: ListeningMode): void {
    if (!this.pair || (mode === "karaoke" && !this.ready())) return;
    this.mode = mode;
    this.route();
    void this.resumeGraph();
    this.update();
  }

  clear(): void {
    this.generation++;
    this.pair = null;
    this.comparisonStarting = false;
    this.issue = "";
    this.originalIssue = "";
    this.audio.pause();
    this.comparisonAudio.pause();
    for (const element of [this.audio, this.comparisonAudio]) {
      element.removeAttribute("src");
      element.load();
    }
    this.element.remove();
    this.update();
  }

  destroy(): void {
    this.clear();
    if (this.graph) void this.graph.context.close().catch((error: unknown) => {
      console.error("Could not close the audio output.", error);
    });
  }

  private ensureGraph(): void {
    if (this.graph) return;
    if (!window.AudioContext) throw new Error("Web Audio is not supported");
    const context = new AudioContext();
    const original = context.createGain();
    const karaoke = context.createGain();
    karaoke.gain.value = 0;
    context.createMediaElementSource(this.audio).connect(original).connect(context.destination);
    context.createMediaElementSource(this.comparisonAudio).connect(karaoke).connect(context.destination);
    this.graph = { context, original, karaoke };
  }

  private async resumeGraph(): Promise<void> {
    const generation = this.generation;
    try {
      await this.graph?.context.resume();
    } catch {
      if (generation !== this.generation) return;
      this.audio.pause();
      this.originalIssue = "The browser could not start audio output. Reload audio, then use Play to retry.";
      this.update();
    }
  }

  private ready(): boolean {
    return Boolean(this.pair && this.graph && !this.issue && !this.originalIssue &&
      Number.isFinite(this.audio.duration) && Number.isFinite(this.comparisonAudio.duration) &&
      Math.abs(this.audio.duration - this.comparisonAudio.duration) <= 0.12 &&
      this.audio.readyState >= 3 && this.comparisonAudio.readyState >= 3 &&
      !this.audio.seeking && !this.comparisonAudio.seeking &&
      Math.abs(this.audio.currentTime - this.comparisonAudio.currentTime) <= 0.15 &&
      (this.audio.paused || !this.comparisonAudio.paused));
  }

  private route(immediate = false): void {
    if (!this.graph) return;
    const now = this.graph.context.currentTime;
    // Both streams run continuously; only the gains change, avoiding a reload or seek on A/B.
    for (const [node, value] of [
      [this.graph.original, this.mode === "original" ? 1 : 0],
      [this.graph.karaoke, this.mode === "karaoke" ? 1 : 0]
    ] as const) {
      node.gain.cancelScheduledValues(now);
      node.gain.setValueAtTime(node.gain.value, now);
      if (immediate) node.gain.setValueAtTime(value, now);
      else node.gain.linearRampToValueAtTime(value, now + 0.01);
    }
  }

  private playError(error: unknown, generation: number): void {
    if (generation !== this.generation || (error instanceof DOMException && error.name === "AbortError")) return;
    this.originalIssue = error instanceof DOMException && error.name === "NotAllowedError"
      ? "Use the player's Play button to allow audio, or reload audio to retry."
      : "This audio could not play. Reload audio to retry, or choose another song.";
    this.audio.pause();
    this.comparisonAudio.pause();
    this.update();
  }

  private sync(): void {
    if (this.syncing || !this.pair || !this.graph || this.issue || this.originalIssue) {
      this.update();
      return;
    }
    if (!Number.isFinite(this.audio.duration) || !Number.isFinite(this.comparisonAudio.duration)) {
      this.update();
      return;
    }
    if (Math.abs(this.audio.duration - this.comparisonAudio.duration) > 0.12) {
      this.issue = "These previews have different lengths and cannot be switched in sync. The original is still available.";
      this.comparisonAudio.pause();
      if (this.mode === "karaoke") this.audio.pause();
      this.update();
      return;
    }
    this.syncing = true;
    if (!this.comparisonAudio.seeking && Math.abs(this.comparisonAudio.currentTime - this.audio.currentTime) > 0.075)
      this.comparisonAudio.currentTime = this.audio.currentTime;
    if (this.audio.paused || this.audio.ended) this.comparisonAudio.pause();
    else if (!this.audio.seeking && this.audio.readyState >= 3 &&
      !(this.comparisonAudio.ended && this.audio.currentTime >= this.audio.duration - 0.15) &&
      this.comparisonAudio.paused && this.comparisonAudio.readyState >= 3 &&
      !this.comparisonAudio.seeking && !this.comparisonStarting) {
      const generation = this.generation;
      this.comparisonStarting = true;
      void this.comparisonAudio.play().catch((error: unknown) => {
        if (generation !== this.generation || (error instanceof DOMException && error.name === "AbortError")) return;
        this.issue = "The karaoke preview could not play. Reload audio to retry. The original is still available.";
        if (this.mode === "karaoke") this.audio.pause();
      }).finally(() => {
        if (generation !== this.generation) return;
        this.comparisonStarting = false;
        this.update();
      });
    }
    this.syncing = false;
    this.update();
  }

  private update(): void {
    const ready = this.ready();
    const issue = this.originalIssue || this.issue;
    const message = issue || (ready
      ? `Listening to ${this.mode === "original" ? "Original" : "Karaoke"}. Same position; switch without restarting.`
      : "Preparing both versions for synchronized playback...");
    if (this.status.textContent !== message) this.status.textContent = message;
    this.status.classList.toggle("is-error", Boolean(issue));
    this.retry.hidden = !issue;
    this.element.dataset.playing = String(!this.audio.paused && ready);
    this.modeLabel.textContent = `${issue ? "Audio unavailable" : !ready ? "Preparing" : this.audio.paused ? "Paused" : "Playing"} / ${this.mode === "original" ? "Original" : "Karaoke"}`;
    this.onChange({ id: this.pair?.id ?? null, mode: this.mode, ready, playing: !this.audio.paused, message, error: Boolean(issue) });
  }
}
