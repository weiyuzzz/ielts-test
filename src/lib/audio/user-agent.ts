/**
 * User-agent sniffing for browser quirks that cannot be feature-detected.
 *
 * Safari's Web Speech recognition is why this exists: Safari ignores
 * `continuous`, ends recognition on every pause, requires a user gesture
 * for start(), and allows only one SpeechRecognition instance per page —
 * so the exam's BrowserTranscriber restart loop flickers the microphone
 * indicator on and off for the whole exam (see
 * files/IELTS-test-mic-flicker-safari-2026-12-02.md). The exam therefore
 * disables browser ASR on Safari and relies on server transcription.
 *
 * A pure function of the UA string, so both the server component (via the
 * `user-agent` request header) and client code (via `navigator.userAgent`)
 * can use it, and so it is unit-testable in Node.
 */

/**
 * True for desktop Safari and iOS Safari. Chrome, Chromium and Edge also
 * ship a `Safari/` token in their UA string, so they are excluded first.
 * A missing/empty UA string is not Safari (browser ASR stays as configured).
 */
export function isSafariUserAgent(ua: string): boolean {
  if (!ua) return false;
  if (/Chrome\/|Chromium\/|Edg\//.test(ua)) return false;
  return /Safari\//.test(ua);
}
