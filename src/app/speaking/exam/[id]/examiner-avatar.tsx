"use client";
import { useEffect, useRef } from "react";
import { examinerEnvelope } from "@/lib/audio/examiner-envelope";
import type { ExaminerGender } from "@/lib/avatar/models";

/**
 * A small animated examiner. The mouth is driven by the loudness of the audio
 * that is playing right now (AnalyserNode RMS), so it opens on stressed
 * syllables and closes between sentences — it follows the content, it is not a
 * decorative loop. When no audio element exists (browser speech synthesis) the
 * mouth falls back to a syllable-paced envelope so it still moves with the line.
 *
 * Everything is written straight to the DOM inside one requestAnimationFrame
 * loop: 60fps animation must not re-render React on every frame.
 *
 * Design: modern flat illustration — young, warm and friendly, still
 * professional. Soft features, warm skin, natural chestnut hair, no wrinkles,
 * no glasses. Female: shoulder-length hair with a side part, teal blouse with
 * a delicate necklace. Male: neat textured crop, navy blazer with a slim
 * terracotta tie. Gender differs in hair and outfit, not in face geometry,
 * so the lip-sync / blink / brow animation reads identically on both.
 */
interface Props {
  speaking: boolean;
  listening: boolean;
  preparing?: boolean;
  name: string;
  gender?: ExaminerGender;
}

export function ExaminerAvatar({ speaking, listening, preparing = false, name, gender = "female" }: Props) {
  const headRef = useRef<SVGGElement | null>(null);
  const mouthRef = useRef<SVGEllipseElement | null>(null);
  const mouthOpenRef = useRef<SVGEllipseElement | null>(null);
  const tongueRef = useRef<SVGEllipseElement | null>(null);
  const eyeLRef = useRef<SVGEllipseElement | null>(null);
  const eyeRRef = useRef<SVGEllipseElement | null>(null);
  const pupilLRef = useRef<SVGCircleElement | null>(null);
  const pupilRRef = useRef<SVGCircleElement | null>(null);
  const browLRef = useRef<SVGPathElement | null>(null);
  const browRRef = useRef<SVGPathElement | null>(null);
  const haloRef = useRef<SVGCircleElement | null>(null);
  const torsoRef = useRef<SVGGElement | null>(null);

  // Mode mirrors live in refs so the animation loop never restarts; they are
  // written in effects (never during render).
  const speakingRef = useRef(speaking);
  const listeningRef = useRef(listening);
  const preparingRef = useRef(preparing);
  useEffect(() => { speakingRef.current = speaking; }, [speaking]);
  useEffect(() => { listeningRef.current = listening; }, [listening]);
  useEffect(() => { preparingRef.current = preparing; }, [preparing]);

  useEffect(() => {
    let raf = 0;
    let amp = 0;
    let brow = 0;
    let nextBlink = 1200;
    let blinkUntil = 0;
    const start = performance.now();

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const t = (now - start) / 1000;
      const talking = speakingRef.current;

      // 1) Target mouth opening.
      let target = 0;
      if (talking) {
        const measured = examinerEnvelope();
        if (measured >= 0) {
          target = measured;
        } else {
          // No analyser: pace the mouth at ~3.4 syllables/second with a phrase
          // envelope on top, so it still starts and stops with the utterance.
          const syl = Math.abs(Math.sin(t * Math.PI * 3.4));
          const phrase = 0.72 + 0.28 * Math.sin(t * 2.2);
          target = Math.pow(syl, 0.7) * phrase;
        }
      }
      // Fast attack, slower release — the way a jaw actually moves.
      amp += (target - amp) * (target > amp ? 0.5 : 0.22);

      // 2) Mouth geometry.
      const rx = 6.2 + amp * 2.4;
      const ry = 0.8 + amp * 5.0;
      mouthRef.current?.setAttribute("rx", rx.toFixed(2));
      mouthRef.current?.setAttribute("ry", ry.toFixed(2));
      mouthOpenRef.current?.setAttribute("rx", (rx * 0.7).toFixed(2));
      mouthOpenRef.current?.setAttribute("ry", Math.max(0, ry - 1.9).toFixed(2));
      tongueRef.current?.setAttribute("opacity", (amp > 0.35 ? Math.min(0.8, (amp - 0.3) * 1.8) : 0).toFixed(2));

      // 3) Head: gentle breathing sway; a small nod while listening.
      const bob = Math.sin(t * 1.15) * 0.7;
      const nod = listeningRef.current ? Math.sin(t * 2.4) * 1.5 : 0;
      const tilt = talking ? Math.sin(t * 1.7) * 1.2 : 0;
      headRef.current?.setAttribute("transform", `translate(0 ${(bob + nod).toFixed(2)}) rotate(${tilt.toFixed(2)} 60 60)`);

      // 4) Brows lift a little on loud syllables / when preparing a question.
      const browTarget = talking ? Math.min(1, amp * 1.2) : preparingRef.current ? 0.5 : 0;
      brow += (browTarget - brow) * 0.15;
      const dy = -brow * 1.4;
      browLRef.current?.setAttribute("transform", `translate(0 ${dy.toFixed(2)})`);
      browRRef.current?.setAttribute("transform", `translate(0 ${dy.toFixed(2)})`);

      // 5) Blink.
      if (now > nextBlink) {
        blinkUntil = now + 130;
        nextBlink = now + 2800 + Math.random() * 3400;
      }
      const closed = now < blinkUntil;
      const eyeRy = closed ? 0.4 : 2.4;
      eyeLRef.current?.setAttribute("ry", String(eyeRy));
      eyeRRef.current?.setAttribute("ry", String(eyeRy));
      const pupilOpacity = closed ? "0" : "1";
      pupilLRef.current?.setAttribute("opacity", pupilOpacity);
      pupilRRef.current?.setAttribute("opacity", pupilOpacity);

      // 6) Speaking halo.
      haloRef.current?.setAttribute("opacity", (talking ? 0.16 + amp * 0.45 : 0).toFixed(2));
      haloRef.current?.setAttribute("r", (34 + amp * 5).toFixed(1));

      // 7) Shoulders breathe.
      const breath = 1 + Math.sin(t * 1.15) * 0.006;
      torsoRef.current?.setAttribute("transform", `translate(60 124) scale(1 ${breath.toFixed(4)}) translate(-60 -124)`);
    };

    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  const female = gender === "female";
  return (
    <div className="relative select-none" aria-label={`${name}, your examiner`} role="img">
      <svg viewBox="0 0 120 132" className="h-32 w-32 sm:h-36 sm:w-36" aria-hidden>
        <defs>
          <linearGradient id="ex-skin" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f8d7b2" />
            <stop offset="100%" stopColor="#eeb183" />
          </linearGradient>
          <linearGradient id="ex-suit" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2f4d6e" />
            <stop offset="100%" stopColor="#1d3247" />
          </linearGradient>
          <linearGradient id="ex-blouse" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#3d938a" />
            <stop offset="100%" stopColor="#2a6f68" />
          </linearGradient>
          <linearGradient id="ex-hair" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#5e3d27" />
            <stop offset="100%" stopColor="#3a2413" />
          </linearGradient>
          <radialGradient id="ex-bg" cx="0.5" cy="0.42" r="0.7">
            <stop offset="0%" stopColor="#eef1f6" />
            <stop offset="100%" stopColor="#e3e8ef" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* soft backdrop */}
        <circle cx="60" cy="58" r="46" fill="url(#ex-bg)" />

        {/* speaking halo */}
        <circle ref={haloRef} cx="60" cy="58" r="34" fill="#6366f1" opacity="0" />

        {/* ---- torso: modern outfit (breathes) ---- */}
        <g ref={torsoRef}>
          {!female && (
            <>
              {/* navy blazer */}
              <path d="M22 132 C24 106 40 95 60 95 C80 95 96 106 98 132 Z" fill="url(#ex-suit)" />
              {/* shirt V */}
              <path d="M49 95 L60 113 L71 95 Z" fill="#f8fafc" />
              {/* lapels */}
              <path d="M49 95 L60 113 L51.5 117 L41.5 99 Z" fill="#16222f" />
              <path d="M71 95 L60 113 L68.5 117 L78.5 99 Z" fill="#16222f" />
              {/* slim terracotta tie */}
              <path d="M59.5 99 L60.5 99 L60.2 103 L61.4 116 L60 120 L58.6 116 L59.8 103 Z" fill="#c96f4a" />
              <path d="M59 99.5 h2 v2 h-2 Z" fill="#b25a38" />
            </>
          )}
          {female && (
            <>
              {/* teal blouse */}
              <path d="M22 132 C24 106 40 95 60 95 C80 95 96 106 98 132 Z" fill="url(#ex-blouse)" />
              {/* scoop neckline */}
              <path d="M50 95 Q60 106 70 95 L70 98.5 Q60 109.5 50 98.5 Z" fill="#eaf4f2" />
              {/* delicate gold necklace */}
              <path d="M51 101 Q60 108 69 101" stroke="#d9b36c" strokeWidth="1.1" fill="none" />
              <circle cx="60" cy="107" r="1.3" fill="#d9b36c" />
            </>
          )}
        </g>

        {/* ---- hair BACK layer ---- */}
        {female && (
          <>
            {/* shoulder-length hair with rounded ends */}
            <path d="M30 54 C28 74 32 88 40 93 C38 82 37 68 38 58 C40 46 48 40 60 39 C72 40 80 46 82 58 C83 68 82 82 80 93 C88 88 92 74 90 54 C88 33 76 24 60 24 C44 24 32 33 30 54 Z" fill="url(#ex-hair)" />
            {/* soft highlight strands */}
            <path d="M40 44 C38 56 39 70 42 82" stroke="#8a5a34" strokeWidth="2" fill="none" opacity="0.5" />
            <path d="M80 44 C82 56 81 70 78 82" stroke="#8a5a34" strokeWidth="2" fill="none" opacity="0.5" />
          </>
        )}
        {!female && (
          <>
            {/* short back + sides, full hairline */}
            <path d="M35 52 C35 40 40 32 48 29 C45 36 44 44 44 52 C44 62 45 70 48 75 C41 70 35 62 35 52 Z" fill="url(#ex-hair)" />
            <path d="M85 52 C85 40 80 32 72 29 C75 36 76 44 76 52 C76 62 75 70 72 75 C79 70 85 62 85 52 Z" fill="url(#ex-hair)" />
          </>
        )}

        {/* ---- head group (animated) ---- */}
        <g ref={headRef}>
          {/* neck */}
          <rect x="53" y="80" width="14" height="18" rx="6" fill="#e9ad81" />
          {/* ears */}
          <circle cx="33" cy="60" r="5" fill="#f1c49c" />
          <circle cx="87" cy="60" r="5" fill="#f1c49c" />
          <circle cx="33" cy="60" r="2" fill="#dc9a70" />
          <circle cx="87" cy="60" r="2" fill="#dc9a70" />
          {/* head — soft, round, youthful */}
          <ellipse cx="60" cy="56" rx="25" ry="27.5" fill="url(#ex-skin)" />

          {/* male: neat textured crop, full hairline */}
          {!female && (
            <path d="M36 48 C35 34 46 27 60 27 C74 27 85 34 84 48 C83 41 78 36.5 70 35.5 C64 38.5 56 38.5 50 35.5 C42 36.5 37 41 36 48 Z" fill="url(#ex-hair)" />
          )}
          {/* female: side-parted fringe + face-framing strand */}
          {female && (
            <>
              <path d="M34 50 C33 32 44 23 60 23 C76 23 87 32 86 50 C86 42 82 35 74 32 C66 36 52 38 44 36 C38 38 35 43 34 50 Z" fill="url(#ex-hair)" />
              <path d="M82 44 C85 54 84 66 80 74 C83 64 83 52 81 44 Z" fill="url(#ex-hair)" opacity="0.9" />
            </>
          )}

          {/* brows — soft, gently arched */}
          {female ? (
            <>
              <path ref={browLRef} d="M45.5 45.5 q6 -2.6 11.5 -0.8" stroke="#4a3220" strokeWidth="2" strokeLinecap="round" fill="none" />
              <path ref={browRRef} d="M63 44.7 q6 -1.8 11.5 0.6" stroke="#4a3220" strokeWidth="2" strokeLinecap="round" fill="none" />
            </>
          ) : (
            <>
              <path ref={browLRef} d="M45.5 45.8 q6 -1.6 11.5 -0.4" stroke="#3a2a1a" strokeWidth="2.2" strokeLinecap="round" fill="none" />
              <path ref={browRRef} d="M63 45.4 q6 -1.2 11.5 0.4" stroke="#3a2a1a" strokeWidth="2.2" strokeLinecap="round" fill="none" />
            </>
          )}

          {/* eyes — slightly larger, friendly */}
          <ellipse ref={eyeLRef} cx="51" cy="55" rx="4.5" ry="2.4" fill="#ffffff" stroke="#a9805e" strokeWidth="0.8" />
          <ellipse ref={eyeRRef} cx="69" cy="55" rx="4.5" ry="2.4" fill="#ffffff" stroke="#a9805e" strokeWidth="0.8" />
          <circle ref={pupilLRef} cx="51.5" cy="55" r="1.7" fill="#39322c" />
          <circle ref={pupilRRef} cx="68.5" cy="55" r="1.7" fill="#39322c" />
          <circle cx="50.8" cy="54.4" r="0.6" fill="#ffffff" />
          <circle cx="67.8" cy="54.4" r="0.6" fill="#ffffff" />

          {/* nose */}
          <path d="M60 58.5 q-2 5 1 6.5" stroke="#d69a6e" strokeWidth="1.3" strokeLinecap="round" fill="none" />

          {/* soft blush */}
          <ellipse cx="44.5" cy="65.5" rx="4.2" ry="2.6" fill="#f0a080" opacity="0.4" />
          <ellipse cx="75.5" cy="65.5" rx="4.2" ry="2.6" fill="#f0a080" opacity="0.4" />

          {/* mouth: outer lips + inner cavity + tongue */}
          <ellipse ref={mouthRef} cx="60" cy="72.5" rx="6.2" ry="0.8" fill="#b0525f" />
          <ellipse ref={mouthOpenRef} cx="60" cy="72.5" rx="4.4" ry="0.8" fill="#5f2430" />
          <ellipse ref={tongueRef} cx="60" cy="74.4" rx="2.8" ry="1.3" fill="#e07f92" opacity="0" />
        </g>

        {/* collar */}
        <path d="M48 98 q12 9 24 0" stroke="#dbe3f2" strokeWidth="1.6" fill="none" />
      </svg>
    </div>
  );
}
