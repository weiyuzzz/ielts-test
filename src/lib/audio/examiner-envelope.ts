/**
 * Live amplitude of the examiner's voice, for mouth movement.
 *
 * The mouth should follow what is actually being said, so we measure the real
 * audio instead of guessing: the playing <audio> element is routed through an
 * AnalyserNode and its RMS is returned. Three safety rules keep this from ever
 * being able to break playback:
 *
 *  1. An element is only ever routed BEFORE it starts playing, and only while
 *     the AudioContext is already running (see prepareEnvelopeFor). Routing a
 *     playing element into a suspended — or WebKit-"interrupted" — graph would
 *     silence it while its clock still runs to the end, which is exactly the
 *     Part 1 intro→question bug: the question sounded half-swallowed with no
 *     error anywhere.
 *  2. An element that could not be routed before playback stays unrouted for
 *     its whole lifetime; the caller then falls back to a syllable-paced
 *     mouth, and the audio is untouched.
 *  3. Any failure disables the meter permanently and returns -1; the caller then
 *     falls back to a syllable-paced mouth, and the audio is untouched.
 *
 * Browser speech synthesis has no audio element, so it also returns -1.
 */
import { currentAudioElement } from "./speech";

let ctx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let samples: Float32Array<ArrayBuffer> | null = null;
const sources = new WeakMap<HTMLAudioElement, MediaElementAudioSourceNode>();
/** Elements deliberately never routed: the context was not running when they
 *  were prepared, so routing them later could silence them mid-line. */
const skipped = new WeakSet<HTMLAudioElement>();
let disabled = false;
/** Raw RMS of the most recent analyser sample, or -1 before the first sample. */
let lastRms = -1;
/** performance.now() of the most recent analyser sample. */
let lastSampleAt = 0;

/** True when the graph cannot pass sound right now. Covers "suspended" and
 *  WebKit's non-standard "interrupted" (the audio session was stolen — a call,
 *  another tab, backgrounding) plus "closed". */
function isContextStalled(c: AudioContext): boolean {
  return c.state !== "running";
}

function ensureContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (ctx) return ctx;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) { disabled = true; return null; }
  try {
    ctx = new Ctor();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.6;
    analyser.connect(ctx.destination); // pass-through: silence would be fatal
    samples = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    return ctx;
  } catch {
    disabled = true;
    return null;
  }
}

/** Create/resume the context inside a user gesture (exam start button). */
export function primeEnvelope(): void {
  const c = ensureContext();
  if (c && isContextStalled(c)) void c.resume().catch(() => {});
}

/**
 * Route an element through the lip-sync analyser BEFORE it starts playing.
 * Call this from the playback path before audio.play(). A source is created
 * only when the context is already running: routing a playing element into a
 * stalled graph silences it. When the context is not running, the element is
 * marked skipped and is NEVER routed for its whole lifetime — it plays
 * directly and the mouth falls back to the syllable-paced track. A resume is
 * attempted so the NEXT line can be routed again. Never throws.
 */
export function prepareEnvelopeFor(el: HTMLAudioElement): void {
  if (disabled || sources.has(el) || skipped.has(el)) return;
  const c = ensureContext();
  if (!c || !analyser) return; // no meter available; the element plays untouched
  if (isContextStalled(c)) {
    skipped.add(el);
    void c.resume().catch(() => {});
    return;
  }
  try {
    const src = c.createMediaElementSource(el);
    src.connect(analyser);
    sources.set(el, src);
  } catch {
    disabled = true;
  }
}

/**
 * Raw RMS of a routed element's output, for the playback silence probe.
 *
 *  - -1: nothing to measure — the element was never routed (skipped, or the
 *    meter is unavailable), or the avatar loop has not sampled recently.
 *  - 0: the element IS routed but the graph is stalled. A routed element only
 *    produces sound through the graph, so a stalled graph means silence by
 *    construction, even though the element clock keeps running.
 *  - > 0: live loudness (speech RMS sits around 0.02–0.15).
 */
export function routedElementRms(el: HTMLAudioElement): number {
  if (disabled || !sources.has(el)) return -1;
  const c = ctx;
  if (!c || !analyser || !samples) return -1;
  if (isContextStalled(c)) return 0;
  // The avatar loop refreshes the sample every frame; a stale one says nothing
  // about the current line (e.g. the avatar is not mounted).
  if (performance.now() - lastSampleAt > 500) return -1;
  return lastRms;
}

/**
 * Current loudness 0..1, or -1 when the meter is unavailable (browser voice,
 * suspended context, unsupported browser). Never throws.
 */
export function examinerEnvelope(): number {
  if (disabled) return -1;
  const el = currentAudioElement();
  if (!el || el.paused || el.ended) return -1;
  if (skipped.has(el)) return -1;
  const c = ensureContext();
  if (!c || !analyser || !samples) return -1;
  if (isContextStalled(c)) {
    void c.resume().catch(() => {});
    return -1;
  }
  if (!sources.has(el)) {
    // Fallback for elements that were never prepared (e.g. a path that does
    // not go through playClip): only route while the context is running — the
    // stalled check above already excluded the silencing case.
    try {
      const src = c.createMediaElementSource(el);
      src.connect(analyser);
      sources.set(el, src);
    } catch {
      disabled = true;
      return -1;
    }
  }
  analyser.getFloatTimeDomainData(samples);
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / samples.length);
  lastRms = rms;
  lastSampleAt = performance.now();
  // Speech RMS sits around 0.02–0.15; scale it into a usable 0..1 range.
  return Math.min(1, rms * 4);
}
