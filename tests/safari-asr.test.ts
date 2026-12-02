/**
 * Safari detection for the browser-ASR kill switch (the exam page disables
 * browser ASR on Safari: Web Speech `continuous` is ignored there, so the
 * per-question BrowserTranscriber restart loop flickers the microphone
 * indicator on and off for the whole exam — Safari, 100% reproducible).
 *
 * Run with: npx tsx --test tests/safari-asr.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { isSafariUserAgent } from "../src/lib/audio/user-agent";

const SAFARI_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15";
const SAFARI_IOS =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1";
const CHROME_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const EDGE_WIN =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0";
const CHROMIUM_LINUX =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chromium/120.0.0.0 Safari/537.36";
const FIREFOX_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:121.0) Gecko/20100101 Firefox/121.0";

test("desktop Safari is detected", () => {
  assert.equal(isSafariUserAgent(SAFARI_MAC), true);
});

test("iOS Safari is detected", () => {
  assert.equal(isSafariUserAgent(SAFARI_IOS), true);
});

test("Chrome is not Safari (it also carries a Safari/ token)", () => {
  assert.equal(isSafariUserAgent(CHROME_MAC), false);
});

test("Edge is not Safari", () => {
  assert.equal(isSafariUserAgent(EDGE_WIN), false);
});

test("Chromium is not Safari", () => {
  assert.equal(isSafariUserAgent(CHROMIUM_LINUX), false);
});

test("Firefox is not Safari", () => {
  assert.equal(isSafariUserAgent(FIREFOX_MAC), false);
});

test("missing UA string is not Safari", () => {
  assert.equal(isSafariUserAgent(""), false);
});
