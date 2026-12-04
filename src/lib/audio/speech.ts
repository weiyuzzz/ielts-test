"use client";
/**
 * Client speech services: examiner TTS (server or browser) and browser ASR (Web Speech API).
 *
 * Latency strategy
 * ----------------
 * All synthesis is owned by ONE priority scheduler (./tts-scheduler.ts). The
 * setup screen queues the whole script at BACKGROUND/LOW priority; the line
 * being played is promoted to CURRENT and the next question to NEXT. A live
 * playback NEVER waits behind a background POST warm-up — it goes straight to
 * the buffered POST fallback. The progressive GET stream is deliberately NOT
 * used: the engine's chunked streaming drops leading chunks on long lines.
 *
 * Playback has an explicit lifecycle (./audio-lifecycle.ts): loading → ready →
 * playing → ended | interrupted | failed. An abort is NOT a completed play and
 * a truncated stream is NOT a completed play, so the exam can never advance on
 * a broken examiner voice. One PlaybackGuard owns the single live <audio>.
 */
import { TtsScheduler, TTS_PRIORITY, ttsTaskKey, type TtsPriority, type TtsTaskSnapshot } from "./tts-scheduler";
import { SPEECH_ACTS, type ExaminerSpeechAct } from "@/lib/speaking/speech-act";
import { AudioLifecycle, PlaybackGuard, classifyAudioFailure, outcomeOf, type PlaybackOutcome } from "./audio-lifecycle";
import { prepareEnvelopeFor, routedElementRms } from "./examiner-envelope";
import { audioMetrics, installDevTrace, type AudioSource } from "./metrics";
import { lipSync, type PlaybackMode } from "@/lib/lipsync/controller";
import type { WordSpan } from "@/lib/lipsync/types";

export { TTS_PRIORITY } from "./tts-scheduler";
export type { TtsPriority, TtsTaskSnapshot } from "./tts-scheduler";
export { audioMetrics } from "./metrics";

type SR = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

export function browserAsrSupported() {
  if (typeof window === "undefined") return false;
  const w = window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
  return !!(w.SpeechRecognition || w.webkitSpeechRecognition);
}

/** Continuous Web Speech recognition that auto-restarts (Chrome stops after silences). */
export class BrowserTranscriber {
  private rec: SR | null = null;
  private finals: string[] = [];
  private interim = "";
  private active = false;
  error: string | null = null;
  onUpdate?: (text: string) => void;

  start() {
    const w = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
    const C = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!C) {
      this.error = "unsupported";
      return;
    }
    this.active = true;
    this.finals = [];
    const make = () => {
      const r = new C();
      r.lang = "en-GB";
      r.continuous = true;
      r.interimResults = true;
      r.onresult = (e) => {
        this.interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i];
          if (res.isFinal) this.finals.push(res[0].transcript.trim());
          else this.interim += res[0].transcript;
        }
        this.onUpdate?.(this.text());
      };
      r.onerror = (e) => {
        if (e.error !== "no-speech" && e.error !== "aborted") this.error = e.error;
      };
      r.onend = () => {
        if (this.active && !this.error) {
          try {
            this.rec = make();
            this.rec.start();
          } catch { /* ignore */ }
        }
      };
      return r;
    };
    try {
      this.rec = make();
      this.rec.start();
    } catch (e) {
      this.error = (e as Error).message;
    }
  }

  text() {
    return [...this.finals, this.interim.trim()].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  }

  /** Stop and wait briefly for trailing final results. */
  async stop(): Promise<string> {
    this.active = false;
    const r = this.rec;
    if (r) {
      await new Promise<void>((res) => {
        const t = setTimeout(res, 1200);
        r.onend = () => {
          clearTimeout(t);
          res();
        };
        try {
          r.stop();
        } catch {
          res();
        }
      });
    }
    const out = this.text();
    if (out && !/[.!?]$/.test(out)) return out + ".";
    return out;
  }
}

// ------------------------------------------------------------------ browser voice (fallback)
let voicesCache: SpeechSynthesisVoice[] = [];
let voicesPromise: Promise<SpeechSynthesisVoice[]> | null = null;

/** Warm the voice list before the first line is spoken (avoids a ~1.5 s first-call stall). */
export function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return Promise.resolve([]);
  const immediate = speechSynthesis.getVoices();
  if (immediate.length) {
    voicesCache = immediate;
    return Promise.resolve(immediate);
  }
  if (voicesPromise) return voicesPromise;
  voicesPromise = new Promise((res) => {
    let settled = false;
    const settle = (list: SpeechSynthesisVoice[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      speechSynthesis.removeEventListener("voiceschanged", onChanged);
      voicesCache = list;
      res(list);
    };
    const onChanged = () => {
      const list = speechSynthesis.getVoices();
      if (list.length) settle(list);
    };
    const t = setTimeout(() => settle(speechSynthesis.getVoices()), 1200);
    speechSynthesis.addEventListener("voiceschanged", onChanged);
    setTimeout(onChanged, 0);
  });
  return voicesPromise;
}

export function warmupSpeech(): void {
  if (typeof window === "undefined") return;
  void loadVoices();
  installDevTrace();
}

function voiceScore(v: SpeechSynthesisVoice, pref: string): number {
  let s = 0;
  const lang = v.lang?.toLowerCase() ?? "";
  const name = v.name ?? "";
  if (pref && pref !== "auto" && name === pref) s += 100;
  if (lang.startsWith("en-gb")) s += 30;
  else if (lang.startsWith("en")) s += 10;
  if (/natural|neural|online/i.test(name)) s += 45;
  if (v.localService === false) s += 15;
  if (/google|microsoft|sonia|ryan|libby|daniel|serena|siri/i.test(name)) s += 8;
  return s;
}

function pickVoice(pref: string): SpeechSynthesisVoice | undefined {
  const all = voicesCache.length ? voicesCache : (typeof window !== "undefined" && "speechSynthesis" in window ? speechSynthesis.getVoices() : []);
  const en = all.filter((v) => v.lang?.toLowerCase().startsWith("en"));
  const pool = en.length ? en : all;
  return pool.map((v) => ({ v, score: voiceScore(v, pref) })).sort((a, b) => b.score - a.score)[0]?.v;
}

// ------------------------------------------------------------------ server TTS clip cache
export interface Clip {
  url: string;
  audio: HTMLAudioElement;
  /** The text this clip was synthesized from (lip-sync track identity). */
  text?: string;
  /** Engine-measured word timestamps (X-TTS-Words), for word-anchored lip-sync. */
  words?: WordSpan[];
}

/** Decode the base64 `X-TTS-Words` header into WordSpans. */
function parseWordHeader(header: string | null): WordSpan[] | undefined {
  if (!header) return undefined;
  try {
    const j = JSON.parse(atob(header)) as { word: string; start: number; end: number }[];
    // Engines timestamp punctuation tokens too ("?"); the track's words are
    // text words only, so punctuation must be dropped or anchors never match.
    const words = Array.isArray(j)
      ? j.filter((w) => typeof w?.word === "string" && Number.isFinite(w?.start) && Number.isFinite(w?.end) && !/^[\p{P}\p{S}\s]+$/u.test(w.word))
        .map((w, i) => ({ word: w.word, start: w.start, end: w.end, index: i }))
      : [];
    return words.length ? words : undefined;
  } catch {
    return undefined;
  }
}

/** Model/format identity — set from /api/config so a config change never reuses old audio. */
let ttsModel = "auto";
let ttsFormat = "default";
export function configureTtsIdentity(model?: string | null, format?: string | null): void {
  ttsModel = model || "browser";
  ttsFormat = format || "default";
}

export const keyOf = (text: string, voice: string, act: ExaminerSpeechAct = "question", profile?: string) =>
  ttsTaskKey({ text, voice, model: ttsModel, format: ttsFormat, act, profile: profile ?? "" });
let liveAudio: HTMLAudioElement | null = null;
/** The clip currently on the air — eviction must never tear it down. */
let liveClip: Clip | null = null;
const stopLiveAudio = () => {
  if (liveAudio) {
    try { liveAudio.pause(); } catch { /* ignore */ }
    liveAudio = null;
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) speechSynthesis.cancel();
};
const guard = new PlaybackGuard(stopLiveAudio);

/**
 * The <audio> element currently carrying the examiner's voice, or null when the
 * line is spoken by the browser's own synthesizer (no element exists then).
 * Read-only hook for the lip-sync meter — it must never change playback.
 */
export function currentAudioElement(): HTMLAudioElement | null {
  return liveAudio;
}

/** POST warm-up. Honours the scheduler's AbortSignal so a live GET can cancel it. */
async function fetchClip(text: string, voice: string, act: ExaminerSpeechAct, profile: string | undefined, signal?: AbortSignal): Promise<Clip | null> {
  try {
    const res = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-TTS-Priority": "prefetch" },
      body: JSON.stringify({ text, voice, act, ...(profile ? { profile } : {}) }),
      cache: "no-store",
      signal,
    });
    if (!res.ok) return null;
    const words = parseWordHeader(res.headers.get("X-TTS-Words"));
    const blob = await res.blob();
    if (!blob.size) return null;
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audio.preload = "auto";
    audio.load(); // decode ahead of time → no startup gap at play()
    return { url, audio, text, ...(words ? { words } : {}) };
  } catch {
    return null;
  }
}

const releaseClip = (c: Clip) => {
  // Evicting the clip that is currently on the air used to pause the examiner
  // mid-sentence (the LRU fills up during a full mock). Leave it alone; it will
  // be collected by the next eviction once it is no longer playing.
  if (liveClip === c) return;
  try { c.audio.pause(); } catch { /* ignore */ }
  URL.revokeObjectURL(c.url);
};

export const ttsScheduler = new TtsScheduler<Clip>({
  run: (task, signal) => {
    const t0 = performance.now();
    return fetchClip(task.text, task.voice, (task.act || "question") as ExaminerSpeechAct, task.profile || undefined, signal).then((clip) => {
      audioMetrics.record("tts_synthesis_ms", performance.now() - t0, "cache-miss", task.text.slice(0, 48));
      audioMetrics.record("audio_download_ms", performance.now() - t0, "cache-miss", task.text.slice(0, 48));
      return clip;
    });
  },
  maxParallel: 2,
  maxCache: 60,
  release: releaseClip,
});

/** Prefetch one line. Returns a promise + live status (void-returning legacy callers still work). */
export function prefetchTTSWithPriority(
  text: string,
  voice: string,
  serverTts: boolean,
  priority: TtsPriority,
  act: ExaminerSpeechAct = "question",
  profile?: string,
) {
  if (!serverTts || !text.trim() || typeof window === "undefined") {
    return { key: keyOf(text, voice, act, profile), promise: Promise.resolve(null), ready: () => false, status: () => "cancelled" as const, promote: () => {}, cancel: () => {} };
  }
  return ttsScheduler.request({ text, voice, model: ttsModel, format: ttsFormat, act, profile }, priority);
}

/** Legacy signature kept: `priority=true` means NEXT, otherwise BACKGROUND. */
export function prefetchTTS(
  text: string,
  voice: string,
  serverTts: boolean,
  priority = false,
  act: ExaminerSpeechAct = "question",
  profile?: string,
): void {
  void prefetchTTSWithPriority(text, voice, serverTts, priority ? TTS_PRIORITY.NEXT : TTS_PRIORITY.BACKGROUND, act, profile).promise;
}

// ------------------------------------------------------------------ concurrency (5.3)
// Deployment-specific synthesis parallelism: a local CPU engine wants 1,
// GPU/remote engines parallelise. resolveTtsConcurrency() derives the default;
// the exam page feeds the server-derived value in via configureTtsConcurrency().
let ttsMaxParallelConfigured: number | null = null;
export function configureTtsConcurrency(n: number | null | undefined): void {
  if (n == null || !Number.isFinite(n)) return;
  const v = Math.max(1, Math.min(4, Math.floor(n)));
  if (v === ttsMaxParallelConfigured) return;
  ttsMaxParallelConfigured = v;
  ttsScheduler.setMaxParallel(v);
}

/** Queue the whole script. Repeat forms and no-response backups are LOW priority. */
export function prefetchManyTTSWithPriorities(
  entries: { text: string; priority: TtsPriority; act?: ExaminerSpeechAct }[],
  voice: string,
  serverTts: boolean,
  profile?: string,
): void {
  if (!serverTts || typeof window === "undefined") return;
  const seen = new Set<string>();
  for (const e of entries) {
    if (!e.text?.trim()) continue;
    const act = e.act ?? "question";
    const id = keyOf(e.text, voice, act, profile);
    if (seen.has(id)) continue;
    seen.add(id);
    void prefetchTTSWithPriority(e.text, voice, true, e.priority, act, profile).promise;
  }
}

/** A script line with the delivery it should use. Plain strings default to "question". */
export interface ScriptLine {
  text: string;
  act: ExaminerSpeechAct;
}

/** Legacy signature kept for compatibility; also accepts {text, act} entries. */
export function prefetchManyTTS(lines: (string | ScriptLine)[], voice: string, serverTts: boolean, profile?: string): void {
  prefetchManyTTSWithPriorities(
    lines.map((l) => (typeof l === "string"
      ? { text: l, priority: TTS_PRIORITY.BACKGROUND, act: "question" as ExaminerSpeechAct }
      : { text: l.text, priority: TTS_PRIORITY.BACKGROUND, act: l.act })),
    voice,
    serverTts,
    profile,
  );
}

/** Promote a queued line to CURRENT when playback is about to start. */
export function promoteTTS(text: string, voice: string, act: ExaminerSpeechAct = "question", profile?: string): void {
  ttsScheduler.promote(keyOf(text, voice, act, profile), TTS_PRIORITY.CURRENT);
}

/**
 * Wait for one line's clip. THE wait primitive — say() owns it; speak() never
 * re-requests a full wait when the caller already waited (prewarmedClip).
 * `signal` aborts the WAIT only (the exam's disposeAudio() cancels the
 * underlying synthesis tasks on unmount).
 */
export function waitForTTS(text: string, voice: string, timeoutMs = 15000, act: ExaminerSpeechAct = "question", profile?: string, signal?: AbortSignal): Promise<Clip | null> {
  if (!text.trim()) return Promise.resolve(null);
  const t0 = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // `signal` aborts the WAIT only; the underlying synthesis stays cancellable
  // through the scheduler (exam exit calls disposeAudio() → cancel all tasks).
  const aborted = new Promise<null>((r) => {
    if (signal?.aborted) r(null);
    else signal?.addEventListener("abort", () => r(null), { once: true });
  });
  return Promise.race([
    ttsScheduler.request({ text, voice, model: ttsModel, format: ttsFormat, act, profile }, TTS_PRIORITY.CURRENT).promise,
    new Promise<null>((r) => { timer = setTimeout(() => r(null), timeoutMs); }),
    aborted,
  ]).then((clip) => {
    // User-perceived queue wait: request → ready (or give-up). Failed waits
    // still record so the failure tail is visible in the trace.
    if (clip) audioMetrics.record("tts_queue_wait_ms", performance.now() - t0, "cache-miss", "wait");
    else audioMetrics.record("tts_queue_wait_ms", performance.now() - t0, "none", "wait-failed");
    return clip;
  }).finally(() => { if (timer) clearTimeout(timer); });
}

export function subscribeTts(fn: (s: TtsTaskSnapshot[]) => void): () => void {
  return ttsScheduler.subscribe(fn);
}
export function ttsSnapshot(): TtsTaskSnapshot[] {
  return ttsScheduler.snapshotAll();
}

// ------------------------------------------------------------------ playback primitives
function bindAudio(
  audio: HTMLAudioElement,
  signal: AbortSignal | undefined,
  lifecycle: AudioLifecycle,
  source: AudioSource,
  lipsync: { mode: PlaybackMode; text: string; words?: WordSpan[] },
): Promise<PlaybackOutcome> {
  return new Promise((resolve) => {
    let done = false;
    let started = false;
    let startAt = 0;
    /** First non-zero playback position observed (ms). Stays on the outcome so
     *  the caller can replay a line whose opening was skipped — and is cleared
     *  again when the seek-back is verified to have landed. */
    let startOffsetMs = 0;
    /** Milliseconds into the line when the silence probe fired (undefined when
     *  the line was audible, or when there was no analyser signal to read). */
    let silentStartMs: number | undefined;
    /** Silence-probe timers; cleared in finish() so a settled line never fires. */
    let silenceTimers: ReturnType<typeof setTimeout>[] = [];
    const t0 = performance.now();
    const measured = (extra: { startOffsetMs?: number; silentStartMs?: number }) => {
      let durationMs: number | undefined;
      let playedMs: number | undefined;
      try {
        if (Number.isFinite(audio.duration) && audio.duration > 0) durationMs = Math.round(audio.duration * 1000);
        if (started && Number.isFinite(audio.currentTime)) playedMs = Math.max(0, Math.round((audio.currentTime - startAt) * 1000));
      } catch { /* duration not known yet */ }
      return { ...extra, ...(durationMs !== undefined ? { durationMs } : {}), ...(playedMs !== undefined ? { playedMs } : {}) };
    };
    const finish = (status: "ended" | "interrupted" | "failed", opts: { partial?: boolean; aborted?: boolean } = {}) => {
      if (done) return;
      done = true;
      // Measure BEFORE pausing: a paused element keeps its position, but reading
      // after teardown can race with the media pipeline.
      const m = measured({
        ...(startOffsetMs > 0 ? { startOffsetMs } : {}),
        ...(silentStartMs !== undefined ? { silentStartMs } : {}),
      });
      clearTimeout(watchdog);
      for (const t of silenceTimers) clearTimeout(t);
      silenceTimers = [];
      try { audio.pause(); } catch { /* ignore */ }
      audio.onended = null;
      audio.onerror = null;
      audio.onplaying = null;
      signal?.removeEventListener("abort", onAbort);
      lipSync.end(); // stop the mouth immediately on interrupt/failure/end
      if (status === "interrupted") lifecycle.send("INTERRUPT");
      else if (status === "failed") lifecycle.send("FAIL");
      else lifecycle.send("END");
      const via = source;
      resolve(outcomeOf(status, via, { ...opts, ...m }));
    };
    const onAbort = () => finish("interrupted", { aborted: true });
    const watchdog = setTimeout(() => { if (!started) finish("failed", { aborted: signal?.aborted }); }, 15000);

    /** Next animation frame, with a timer fallback for non-browser runtimes. */
    const nextFrame = (fn: () => void) => {
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(fn);
      else setTimeout(fn, 16);
    };

    /**
     * A seek issued while the element is still buffering can be silently
     * ignored (Safari): the position never moves, no error is thrown, and the
     * line plays from mid-way. Read the position back on the next frame; if it
     * did not land, retry once via pause → seek → play. When the seek is
     * verified to have landed, the recorded offset is cleared — the opening
     * was recovered. A second failure leaves the measured offset on the
     * outcome, so the caller replays the line from the start.
     */
    const verifySeekBack = (retried = false, checks = 0) => {
      nextFrame(() => {
        if (done) return;
        let pos = 0;
        let seeking = false;
        try { pos = audio.currentTime; seeking = audio.seeking; } catch { /* ignore */ }
        // The seek is still in flight: wait for it instead of concluding it failed.
        if (seeking && checks < 30) { verifySeekBack(retried, checks + 1); return; }
        if (pos <= 0.25) { startOffsetMs = 0; return; } // seek landed; opening recovered
        if (!retried) {
          try { audio.pause(); audio.currentTime = 0; } catch { /* ignore */ }
          void audio.play().catch(() => { /* onerror/onended settles the outcome */ });
          verifySeekBack(true);
          return;
        }
        startOffsetMs = Math.round(pos * 1000);
        audioMetrics.record("playback_start_offset_ms", startOffsetMs, source, "seek-back failed twice, marking truncated");
      });
    };

    /**
     * Silence probe: the one detector for "the clock runs but no sound comes
     * out". Samples the lip-sync analyser RMS over the first second of
     * playback; if the element is playing yet every valid sample is ~silence,
     * the line is marked (silentStartMs) so the caller replays it once. The
     * probe abstains whenever there is no analyser signal to read (element
     * never routed, avatar not sampling) — no data is not evidence of silence.
     * Speech RMS sits around 0.02–0.15, so 0.005 is well below any real voice.
     */
    const startSilenceProbe = () => {
      const startWall = performance.now();
      let samples = 0;
      let silentSamples = 0;
      const tick = () => {
        if (done) return;
        const elapsed = performance.now() - startWall;
        if (elapsed >= 1000) {
          if (samples > 0 && silentSamples === samples && !audio.paused && !audio.ended) {
            silentStartMs = Math.round(elapsed);
            audioMetrics.record("playback_silent_start_ms", silentStartMs, source, "playing but analyser RMS ~0 for the first second");
          }
          return;
        }
        let rms = -1;
        try { rms = routedElementRms(audio); } catch { /* ignore */ }
        if (rms >= 0) {
          samples++;
          if (rms < 0.005) silentSamples++;
        }
        silenceTimers.push(setTimeout(tick, 250));
      };
      silenceTimers.push(setTimeout(tick, 250));
    };

    audio.onplaying = () => {
      if (started) return;
      started = true;
      startAt = audio.currentTime;
      clearTimeout(watchdog);
      // A media element that resumed from the previous playback position would
      // silently drop the opening words — the exact "only the second half was
      // spoken" symptom. Pull it back to the start and record the evidence.
      if (startAt > 0.25) {
        startOffsetMs = Math.round(startAt * 1000);
        audioMetrics.record("playback_start_offset_ms", startOffsetMs, source, "started mid-line, seeking back");
        try { audio.currentTime = 0; } catch { /* ignore */ }
        startAt = 0;
        verifySeekBack();
      }
      startSilenceProbe();
      lifecycle.send("PLAY");
      // Sound is actually coming out now: the viseme track follows THIS element's clock.
      lipSync.begin({ mode: lipsync.mode, text: lipsync.text, element: audio, wordAnchors: lipsync.words });
      audioMetrics.record("playback_start_delay_ms", performance.now() - t0, source);
      audioMetrics.record("audio_ready_ms", performance.now() - t0, source);
    };
    audio.onended = () => finish("ended");
    // A stream that breaks AFTER audio already started is a FAILURE (partial),
    // never a normal completion. Callers must not replay it or advance on it.
    audio.onerror = () => finish("failed", { partial: started, aborted: signal?.aborted });
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) { onAbort(); return; }
    void audio.play().catch(() => finish("failed", { aborted: signal?.aborted }));
  });
}

function playClip(clip: Clip, signal?: AbortSignal): Promise<PlaybackOutcome> {
  // A cached clip keeps its <audio> element across turns. Reusing that element
  // lets a previous playback's position (or a pending seek) survive into the new
  // line, and a browser may then start the sentence mid-way. The blob URL lives
  // in local memory, so a fresh element per playback costs nothing and always
  // starts from zero.
  const audio = clip.url ? new Audio(clip.url) : clip.audio;
  audio.preload = "auto";
  liveAudio = audio;
  liveClip = clip;
  const lifecycle = new AudioLifecycle("tts-clip");
  lifecycle.send("LOAD");
  lifecycle.send("READY");
  lifecycle.subscribe((s, prev) => audioMetrics.recordState("tts-clip", s, prev));
  try { audio.currentTime = 0; } catch { /* not seekable yet */ }
  // Route the element through the lip-sync analyser BEFORE it starts playing,
  // and only while the context is already running — routing a playing element
  // into a stalled graph silences it (Part 1 intro→question bug). When the
  // context is not running the element simply stays unrouted and plays
  // directly; the mouth falls back to the syllable-paced track.
  prepareEnvelopeFor(audio);
  return bindAudio(audio, signal, lifecycle, "cache-hit", { mode: "clip", text: clip.text ?? "", words: clip.words })
    .finally(() => { if (liveClip === clip) liveClip = null; });
}

/** Pre-recorded bank audio, played through the SAME single-owner guard. */
export function speakPreset(url: string, signal?: AbortSignal, text?: string): Promise<PlaybackOutcome> {
  const key = `preset:${url}`;
  const begun = guard.begin(key);
  if (!begun) return Promise.resolve(outcomeOf("interrupted", "preset", { aborted: false }));
  const src = presetUrl(url);
  const audio = new Audio(src);
  audio.preload = "auto";
  liveAudio = audio;
  const lifecycle = new AudioLifecycle("preset");
  lifecycle.send("LOAD");
  lifecycle.send("READY");
  lifecycle.subscribe((s, prev) => audioMetrics.recordState("preset", s, prev));
  prepareEnvelopeFor(audio); // same rule as playClip: route before play, only while running
  return bindAudio(audio, signal, lifecycle, "preset", { mode: "preset", text: text ?? "" }).then((o) => {
    guard.finish(begun.generation, key);
    return o;
  });
}

// ------------------------------------------------------------------ preset audio preloading
const presetCache = new Map<string, Promise<string>>();
const presetObjectUrls = new Map<string, string>();

/** Download questionAudioUrl ahead of time; returns the (possibly blob) URL. */
export function preloadPresetAudio(url: string): Promise<string> {
  const existing = presetCache.get(url);
  if (existing) return existing;
  const p = (async () => {
    const t0 = performance.now();
    try {
      const res = await fetch(url, { cache: "force-cache" });
      if (!res.ok) return url;
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      presetObjectUrls.set(url, objectUrl);
      audioMetrics.record("audio_download_ms", performance.now() - t0, "preset", url.slice(0, 64));
      return objectUrl;
    } catch {
      audioMetrics.record("audio_download_ms", performance.now() - t0, "preset", "failed");
      return url;
    }
  })();
  presetCache.set(url, p);
  return p;
}

function presetUrl(url: string): string {
  return presetObjectUrls.get(url) ?? url;
}

// ------------------------------------------------------------------ speak
export interface SpeakOptions {
  serverTts: boolean;
  voice: string;
  /** How this line should be delivered (greeting, question, instruction …).
   *  It changes the prosody/instructions sent to the engine, so it is part of the
   *  cache identity — never reuse a question clip for a closing line. */
  act?: ExaminerSpeechAct;
  /** VoiceProfile id. When set the server uses it (and its provider) instead of
   *  the raw voice name, which is how a session's voice stays fixed. */
  profileId?: string;
  /** Forbid the robotic browser-voice fallback: when synthesis fails, report
   *  failure instead of speaking with the OS voice. Used by the Lip Sync Lab
   *  where the whole point is to audition the REAL voice. */
  noBrowserFallback?: boolean;
  /**
   * Bounded synthesis wait for callers that ALREADY waited for the audio
   * (the exam's say() gate waits per line before playing). One waitForTTS with
   * this budget, NO 120 s + 3×retry loop — without it a dead engine stalls the
   * exam for minutes re-waiting for audio that already failed once. Direct
   * callers (Voice Lab, settings audition) keep the full retry behaviour.
   */
  waitBudgetMs?: number;
  /**
   * Single-wait-responsibility contract (5.1): when PRESENT, the caller has
   * already run the wait — a Clip plays immediately, null goes straight to the
   * buffered fallback, and doSpeak never re-waits or re-promotes the task.
   * Omitted → doSpeak owns the wait (direct callers keep the old behaviour).
   */
  prewarmedClip?: Clip | null;
  signal?: AbortSignal;
}
export interface SpeakResult {
  ok: boolean;
  via: string;
  /** Explicit lifecycle outcome — never conflates interrupted/failed with ended. */
  outcome: PlaybackOutcome;
}

/** Dedup: two concurrent requests for the same line join ONE playback. */
const activeSpeaks = new Map<string, Promise<SpeakResult>>();

export function speak(text: string, opts: SpeakOptions): Promise<SpeakResult> {
  const key = keyOf(text, opts.voice, opts.act ?? "question", opts.profileId);
  const existing = activeSpeaks.get(key);
  if (existing) return existing;
  const p = doSpeak(text, opts, key).finally(() => activeSpeaks.delete(key));
  activeSpeaks.set(key, p);
  return p;
}

async function doSpeak(text: string, opts: SpeakOptions, key: string): Promise<SpeakResult> {
  if (!text.trim()) return { ok: true, via: "none", outcome: outcomeOf("ended", "none") };
  const act = opts.act ?? "question";
  const profile = opts.profileId;
  const begun = guard.begin(key);
  if (!begun) return { ok: false, via: "duplicate", outcome: outcomeOf("interrupted", "duplicate") };

  const finish = (r: SpeakResult): SpeakResult => {
    guard.finish(begun.generation, key);
    // Rate metrics (5.5): 0/1 samples so rates are means over the trace.
    audioMetrics.record("audio_cache_hit", r.via === "server-cache" ? 1 : 0, r.via === "server-cache" ? "cache-hit" : "cache-miss", r.via);
    if (!r.ok) {
      const f = classifyAudioFailure({ outcome: r.outcome });
      audioMetrics.record("audio_playback_failure", 1, "none", f.kind);
    }
    return r;
  };

  if (opts.signal?.aborted) return finish({ ok: false, via: "aborted", outcome: outcomeOf("interrupted", "none", { aborted: true }) });

  if (opts.serverTts) {
    // 1) A finished prefetch plays instantly. No 1500 ms race, no cache deletion.
    const readyClip = opts.prewarmedClip !== undefined ? opts.prewarmedClip : ttsScheduler.get(key);
    if (readyClip) {
      audioMetrics.record("tts_synthesis_ms", 0, "cache-hit", text.slice(0, 48));
      audioMetrics.record("audio_cache_hit", 1, "cache-hit", "play");
      const o = await playClip(readyClip, opts.signal);
      if (o.status === "ended") return finish({ ok: true, via: "server-cache", outcome: o });
      if (o.status === "interrupted") return finish({ ok: false, via: "server-cache", outcome: o });
    } else if (opts.prewarmedClip !== undefined) {
      // 2) Single-wait-responsibility: the caller already waited and there is
      //    NO clip. One bounded buffered attempt (no re-promote, no re-wait
      //    loop), then the browser-fallback rules below decide.
      const clip = await fetchClip(text, opts.voice, act, profile, opts.signal);
      if (clip) {
        const o = await playClip(clip, opts.signal);
        releaseClip(clip);
        if (o.status === "ended") return finish({ ok: true, via: "server-buffered", outcome: o });
        if (o.status === "interrupted") return finish({ ok: false, via: "server-buffered", outcome: o });
      }
    } else {
      // 2b) doSpeak owns the wait (direct callers). The exam experience
      //    REQUIRES the real examiner voice (a robotic browser fallback
      //    mid-exam is worse than a short wait), so wait for the synthesis
      //    the scheduler is running/queuing at CURRENT priority. If the
      //    engine is down (e.g. an MPS crash), launchd restarts it within
      //    seconds + model warm-up — poll until it answers instead of giving
      //    up to a truncated stream.
      promoteTTS(text, opts.voice, act, profile);
      let warmed: Clip | null;
      if (opts.waitBudgetMs !== undefined) {
        // Caller declared its own budget: ONE bounded wait, then let the
        // caller's own fallback chain handle the failure.
        warmed = await waitForTTS(text, opts.voice, opts.waitBudgetMs, act, profile);
      } else {
        warmed = await waitForTTS(text, opts.voice, 120_000, act, profile);
        for (let attempt = 0; !warmed && attempt < 3 && !opts.signal?.aborted; attempt++) {
          // Engine crash-restart window: ~5s restart + ~20s model warm-up.
          await new Promise((r) => setTimeout(r, 10_000));
          warmed = await waitForTTS(text, opts.voice, 60_000, act, profile);
        }
      }
      if (warmed) {
        const o = await playClip(warmed, opts.signal);
        if (o.status === "ended") return finish({ ok: true, via: "server-cache", outcome: o });
        if (o.status === "interrupted") return finish({ ok: false, via: "server-cache", outcome: o });
      } else {
        // 3) Synthesis unavailable even after the waits: buffered fallback.
        //    The progressive stream is deliberately NOT used: the engine's
        //    chunked streaming drops leading chunks on long lines ("only the
        //    second half was spoken") and streaming is disabled server-side.
        const clip = await fetchClip(text, opts.voice, act, profile, opts.signal);
        if (clip) {
          const o = await playClip(clip, opts.signal);
          // Playback has finished (or been aborted): release the temporary blob
          // URL. The server-side cache retains the clip for any later repeat.
          releaseClip(clip);
          if (o.status !== "failed") return finish({ ok: o.status === "ended", via: "server-buffered", outcome: o });
        }
      }
    }
  }

  // 4) Browser voice fallback (kept from the original implementation).
  if (opts.noBrowserFallback) {
    // Callers that audition the real voice refuse the robotic OS fallback.
    return finish({ ok: false, via: "none", outcome: outcomeOf("failed", "none") });
  }
  if (typeof window === "undefined" || !("speechSynthesis" in window)) {
    return finish({ ok: false, via: "none", outcome: outcomeOf("failed", "none") });
  }
  await loadVoices();
  const browserOutcome = await new Promise<PlaybackOutcome>((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    const v = pickVoice(opts.voice);
    if (v) u.voice = v;
    u.lang = v?.lang || "en-GB";
    // The browser voice has no SSML, but rate/pitch still separate a greeting
    // from an instruction instead of delivering every line identically.
    const style = SPEECH_ACTS[act];
    u.rate = Math.min(2, Math.max(0.5, 0.94 * style.browserRateFactor));
    u.pitch = Math.min(2, Math.max(0, 1 * style.browserPitchFactor));
    const lifecycle = new AudioLifecycle("browser-voice");
    lifecycle.send("LOAD");
    lifecycle.send("READY");
    lifecycle.subscribe((s, prev) => audioMetrics.recordState("browser-voice", s, prev));
    const t0 = performance.now();
    let done = false;
    const startedAt = performance.now();
    const heartbeat = setInterval(() => {
      if (speechSynthesis.speaking && !speechSynthesis.paused) {
        speechSynthesis.pause();
        speechSynthesis.resume();
      }
    }, 8000);
    const max = setTimeout(() => end("failed"), Math.max(6000, text.length * 110));
    function end(status: "ended" | "interrupted" | "failed") {
      if (done) return;
      done = true;
      clearTimeout(max);
      clearInterval(heartbeat);
      lipSync.end(); // browser mode mouth stops with the utterance
      lifecycle.send(status === "ended" ? "END" : status === "interrupted" ? "INTERRUPT" : "FAIL");
      if (status === "ended") audioMetrics.record("playback_start_delay_ms", performance.now() - t0, "browser");
      resolve(outcomeOf(status, "browser", { aborted: status === "interrupted" }));
    }
    // Browser mode has no <audio> element: wall-clock sampling, corrected by
    // word boundaries where the browser fires them. Always "approximate".
    const wordOffsets = wordCharOffsets(text);
    u.onstart = () => {
      lifecycle.send("PLAY");
      lipSync.begin({ mode: "browser", text, element: null, startedAtWallMs: startedAt });
    };
    u.onboundary = (ev) => {
      const wi = wordIndexForChar(wordOffsets, ev.charIndex ?? 0);
      if (wi >= 0) lipSync.onBrowserBoundary(wi, (performance.now() - startedAt) / 1000);
    };
    u.onend = () => end("ended");
    u.onerror = () => end("failed");
    opts.signal?.addEventListener("abort", () => {
      speechSynthesis.cancel();
      end("interrupted");
    }, { once: true });
    const wasBusy = speechSynthesis.speaking || speechSynthesis.pending;
    if (wasBusy) speechSynthesis.cancel();
    const start = () => { if (!done) speechSynthesis.speak(u); };
    if (wasBusy) setTimeout(start, 80);
    else start();
  });
  return finish({ ok: browserOutcome.status === "ended", via: "browser", outcome: browserOutcome });
}

/** Word start offsets (char index) for browser boundary→word mapping. */
function wordCharOffsets(text: string): number[] {
  const offs: number[] = [];
  const re = /\S+/g;
  for (let m = re.exec(text); m; m = re.exec(text)) offs.push(m.index);
  return offs;
}

function wordIndexForChar(offsets: number[], charIndex: number): number {
  let idx = -1;
  for (let i = 0; i < offsets.length; i++) {
    if (offsets[i] <= charIndex) idx = i;
    else break;
  }
  return idx;
}

/** Stop all audio and cancel every queued synthesis task (exam exit / unload). */
export function stopSpeaking(): void {
  lipSync.end();
  guard.interrupt();
  stopLiveAudio();
  ttsScheduler.cancelBelow(TTS_PRIORITY.CURRENT);
}

/** Full teardown: also releases clip URLs and preset blobs. */
export function disposeAudio(): void {
  lipSync.end();
  guard.dispose();
  stopLiveAudio();
  ttsScheduler.dispose();
  activeSpeaks.clear();
  for (const [, objectUrl] of presetObjectUrls) URL.revokeObjectURL(objectUrl);
  presetObjectUrls.clear();
  presetCache.clear();
}

/** Re-arm the module-level singletons after a StrictMode remount. */
export function rearmAudio(): void {
  guard.rearm();
  ttsScheduler.rearm();
}
