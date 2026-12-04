import type { NextConfig } from "next";

/**
 * Security headers (audit #28). The app is self-contained: Three.js/GLB
 * models, the AudioWorklet module and all API calls are same-origin, audio
 * plays back from blob: object URLs, and there are no external fonts or
 * scripts — so a strict CSP is safe. `unsafe-inline` on scripts/styles is
 * what Next.js itself needs for its inlined bootstrap; `unsafe-eval` is
 * added only in development (Next HMR), never in production.
 *
 * `connect-src` must also allow `blob:`: GLTFLoader decodes the textures
 * embedded in a GLB through ImageBitmapLoader, which FETCHes an in-memory
 * blob: URL. With only `'self'` every texture is blocked, materials fall
 * back to untextured MeshStandardMaterial and the examiner renders as a
 * grey clay model. Allowing blob: here grants no network access — those
 * URLs can only be created from data already on this origin.
 */
const isDev = process.env.NODE_ENV !== "production";

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob: data:",
  "font-src 'self' data:",
  "connect-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

const nextConfig: NextConfig = {
  async headers() {
    return [{ source: "/(.*)", headers: securityHeaders }];
  },
};

export default nextConfig;
