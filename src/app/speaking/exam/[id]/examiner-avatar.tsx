"use client";
import { useEffect, useRef } from "react";
import { examinerEnvelope } from "@/lib/audio/examiner-envelope";
import type { ExaminerGender } from "@/lib/avatar/models";

/**
 * Variant 4 — 参考图风格 (reference style, semi-realistic soft illustration).
 * Built from the owner's reference image: two IELTS examiners, soft
 * semi-realistic shading, natural faces, professional clothing.
 * Female: voluminous golden BIG WAVES (wide S-curve waves falling past the
 * shoulders), soft smile, small gold hoop earrings, black blazer over a
 * cream top. Male: wavy brown hair, short neat beard + moustache, navy
 * suit, light-blue shirt, dark tie.
 *
 * Scope note: the reference is a full scene (two people at a desk, wall
 * sign, plant). The app avatar is a BUST portrait in a 120x132 viewBox,
 * so only the STYLE is adapted — faces, hair, clothing palette. The desk,
 * sign and background are not reproduced.
 *
 * Animation contract (identical to examiner-avatar.tsx): same 12 refs, same
 * viewBox 0 0 120 132, same rAF loop, same animation anchor coordinates
 * (mouth 60/72.5, eyes 51/69/55, halo 60/58 r34, torso pivot 60/124).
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
  // Unique gradient-ID prefix per variant + gender (no collisions on a
  // shared preview page with several SVGs mounted at once).
  const p = female ? "xr2-f" : "xr2-m";
  return (
    <div className="relative select-none" aria-label={`${name}, your examiner`} role="img">
      <svg viewBox="0 0 120 132" className="h-32 w-32 sm:h-36 sm:w-36" aria-hidden>
        <defs>
          <linearGradient id={`${p}-skin`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f7d5b1" />
            <stop offset="100%" stopColor="#eaa97e" />
          </linearGradient>
          <linearGradient id={`${p}-top`} x1="0" y1="0" x2="0" y2="1">
            {female ? (
              <>
                <stop offset="0%" stopColor="#2e2e33" />
                <stop offset="100%" stopColor="#1a1a1e" />
              </>
            ) : (
              <>
                <stop offset="0%" stopColor="#2e3d5c" />
                <stop offset="100%" stopColor="#1b2740" />
              </>
            )}
          </linearGradient>
          <linearGradient id={`${p}-hair`} x1="0" y1="0" x2="0" y2="1">
            {female ? (
              <>
                <stop offset="0%" stopColor="#f0cd8b" />
                <stop offset="55%" stopColor="#d9ab5e" />
                <stop offset="100%" stopColor="#b9853a" />
              </>
            ) : (
              <>
                <stop offset="0%" stopColor="#7c563a" />
                <stop offset="100%" stopColor="#4a2f1c" />
              </>
            )}
          </linearGradient>
          <radialGradient id={`${p}-bg`} cx="0.5" cy="0.42" r="0.7">
            <stop offset="0%" stopColor="#f5f2ee" />
            <stop offset="100%" stopColor="#ede9e3" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* soft warm backdrop */}
        <circle cx="60" cy="58" r="46" fill={`url(#${p}-bg)`} />

        {/* speaking halo */}
        <circle ref={haloRef} cx="60" cy="58" r="34" fill="#6366f1" opacity="0" />

        {/* ---- torso: professional outfit (breathes) ---- */}
        <g ref={torsoRef}>
          <path d="M22 132 C24 106 40 95 60 95 C80 95 96 106 98 132 Z" fill={`url(#${p}-top)`} />
          {female ? (
            <>
              {/* cream top under a black blazer */}
              <path d="M49 95 L60 112 L71 95 Z" fill="#f5efe4" />
              <path d="M49 95 L60 112 L51.5 116.5 L41.5 99 Z" fill="#3a3a40" />
              <path d="M71 95 L60 112 L68.5 116.5 L78.5 99 Z" fill="#3a3a40" />
              {/* blazer button */}
              <circle cx="60" cy="120" r="1.4" fill="#55555c" />
            </>
          ) : (
            <>
              {/* light-blue shirt + lapels + dark navy tie */}
              <path d="M49 95 L60 113 L71 95 Z" fill="#dbe7f2" />
              <path d="M49 95 L60 113 L51.5 117 L41.5 99 Z" fill="#232f47" />
              <path d="M71 95 L60 113 L68.5 117 L78.5 99 Z" fill="#232f47" />
              <path d="M59.4 99 L60.6 99 L60.2 103 L61.6 116 L60 120 L58.4 116 L59.8 103 Z" fill="#1f2c44" />
              <path d="M58.9 99.5 h2.2 v2.2 h-2.2 Z" fill="#2c3d5e" />
            </>
          )}
        </g>

        {/* ---- hair BACK layer ---- */}
        {female && (
          <>
            {/* voluminous golden BIG WAVES: wide S-curves on both sides,
                falling past the shoulders onto the blazer. Sides bulge out
                to x≈18/102 so the hair reads wide and full; the bottom edge
                dips at the sides and rises behind the neck in the middle. */}
            <path d="M29 50 C23 56 21 62 24 68 C27 74 24 80 21 86 C18 92 21 99 27 102 C31 104 36 103 38 99 C40 96 44 95 48 96 C52 97 56 98 60 98 C64 98 68 97 72 96 C76 95 80 96 82 99 C84 103 89 104 93 102 C99 99 102 92 99 86 C96 80 93 74 96 68 C99 62 97 56 91 50 C89 32 76 22 60 22 C44 22 31 32 29 50 Z" fill={`url(#${p}-hair)`} />
            {/* wave crests: highlight + lowlight strokes following the S-curves */}
            <path d="M26 58 C22 66 24 74 21 82 C19 88 21 95 25 100" stroke="#f6e2b0" strokeWidth="2" fill="none" opacity="0.65" />
            <path d="M94 58 C98 66 96 74 99 82 C101 88 99 95 95 100" stroke="#f6e2b0" strokeWidth="2" fill="none" opacity="0.65" />
            <path d="M33 62 C30 70 32 80 29 90 C28 94 29 98 31 101" stroke="#eed6a6" strokeWidth="1.6" fill="none" opacity="0.55" />
            <path d="M87 62 C90 70 88 80 91 90 C92 94 91 98 89 101" stroke="#eed6a6" strokeWidth="1.6" fill="none" opacity="0.55" />
            <path d="M40 46 C38 58 39 72 41 84" stroke="#a87f45" strokeWidth="1.2" fill="none" opacity="0.4" />
            <path d="M80 46 C82 58 81 72 79 84" stroke="#a87f45" strokeWidth="1.2" fill="none" opacity="0.4" />
          </>
        )}
        {!female && (
          <>
            {/* short wavy sides + back, full hairline */}
            <path d="M34 50 C34 40 38 33 44 30 C42 36 41 44 41 52 C41 62 43 70 46 76 C40 70 34 62 34 50 Z" fill={`url(#${p}-hair)`} />
            <path d="M86 50 C86 40 82 33 76 30 C78 36 79 44 79 52 C79 62 77 70 74 76 C80 70 86 62 86 50 Z" fill={`url(#${p}-hair)`} />
          </>
        )}

        {/* ---- head group (animated) ---- */}
        <g ref={headRef}>
          {/* neck + soft shadow under the chin */}
          <rect x="53" y="80" width="14" height="18" rx="6" fill="#e2a87f" />
          <ellipse cx="60" cy="82" rx="7" ry="2.4" fill="#d69a6e" opacity="0.35" />
          {/* ears */}
          <circle cx="33" cy="60" r="5" fill="#eec099" />
          <circle cx="87" cy="60" r="5" fill="#eec099" />
          <circle cx="33" cy="60" r="2" fill="#dc9f76" />
          <circle cx="87" cy="60" r="2" fill="#dc9f76" />
          {/* female: small gold hoop earrings */}
          {female && (
            <>
              <circle cx="33" cy="65.5" r="1.7" fill="none" stroke="#c9a86a" strokeWidth="1.1" />
              <circle cx="87" cy="65.5" r="1.7" fill="none" stroke="#c9a86a" strokeWidth="1.1" />
            </>
          )}
          {/* head */}
          <ellipse cx="60" cy="56" rx="25" ry="27.5" fill={`url(#${p}-skin)`} />
          {/* soft cheek shading + faint blush */}
          <ellipse cx="45" cy="66" rx="5" ry="3" fill="#d89b6d" opacity="0.22" />
          <ellipse cx="75" cy="66" rx="5" ry="3" fill="#d89b6d" opacity="0.22" />
          <ellipse cx="44" cy="64" rx="3" ry="1.8" fill="#e08a7a" opacity="0.18" />
          <ellipse cx="76" cy="64" rx="3" ry="1.8" fill="#e08a7a" opacity="0.18" />

          {/* male: short neat beard along the jaw + moustache (drawn under the mouth) */}
          {!female && (
            <>
              <path d="M37 58 C36 68 44 80 60 82.5 C76 80 84 68 83 58 C81 66 77 71 69 74.5 C65 76.5 62 78.5 60 78.5 C58 78.5 55 76.5 51 74.5 C43 71 39 66 37 58 Z" fill="#6b4a32" opacity="0.95" />
              <path d="M52 70.5 Q60 67.5 68 70.5 Q64 72 60 72 Q56 72 52 70.5 Z" fill="#6b4a32" opacity="0.95" />
            </>
          )}

          {/* male: voluminous wavy swept-back hair */}
          {!female && (
            <>
              <path d="M35 50 C33 34 44 25 60 24 C76 25 87 34 85 50 C84 42 80 36 73 34.5 C66 38 54 38 47 34.5 C40 36 36 42 35 50 Z" fill={`url(#${p}-hair)`} />
              <path d="M46 30 q7 -3 14 -1" stroke="#9a6f4a" strokeWidth="1.2" fill="none" opacity="0.6" />
              <path d="M52 35 q6 -1.5 11 0" stroke="#9a6f4a" strokeWidth="1" fill="none" opacity="0.45" />
            </>
          )}
          {/* female: centre-parted crown flowing into big waves +
              face-framing wave strands (stay clear of eyes/brows/mouth) */}
          {female && (
            <>
              <path d="M32 50 C30 30 44 21 60 21 C76 21 90 30 88 50 C87 43 83 36 76 32 C70 35 65 38 60 38 C55 38 50 35 44 32 C37 36 33 43 32 50 Z" fill={`url(#${p}-hair)`} />
              {/* centre part line */}
              <path d="M60 22 C59 27 59 31 60 35" stroke="#a87f45" strokeWidth="1.1" fill="none" opacity="0.45" />
              <path d="M46 28 q7 -3 14 -1" stroke="#f6e2b0" strokeWidth="1.4" fill="none" opacity="0.5" />
              {/* left + right face-framing wave ribbons */}
              <path d="M40 36 C35 46 36 58 32 68 C29 76 30 86 35 93 C38 96 41 94 40 90 C38 83 39 74 41 66 C43 56 42 45 44 38 Z" fill={`url(#${p}-hair)`} opacity="0.95" />
              <path d="M80 36 C85 46 84 58 88 68 C91 76 90 86 85 93 C82 96 79 94 80 90 C82 83 81 74 79 66 C77 56 78 45 76 38 Z" fill={`url(#${p}-hair)`} opacity="0.95" />
              <path d="M38 44 C35 54 36 64 33 73" stroke="#f6e2b0" strokeWidth="1.4" fill="none" opacity="0.55" />
              <path d="M82 44 C85 54 84 64 87 73" stroke="#f6e2b0" strokeWidth="1.4" fill="none" opacity="0.55" />
            </>
          )}

          {/* brows — female soft arched, male fuller straighter */}
          {female ? (
            <>
              <path ref={browLRef} d="M45.5 45.5 q6 -2.8 11.5 -1.2" stroke="#8a6a45" strokeWidth="1.9" strokeLinecap="round" fill="none" />
              <path ref={browRRef} d="M63 44.3 q6 -2 11.5 0.6" stroke="#8a6a45" strokeWidth="1.9" strokeLinecap="round" fill="none" />
            </>
          ) : (
            <>
              <path ref={browLRef} d="M45.5 45.5 q6 -2.2 11.5 -0.8" stroke="#5a4028" strokeWidth="2.2" strokeLinecap="round" fill="none" />
              <path ref={browRRef} d="M63 44.7 q6 -1.6 11.5 0.8" stroke="#5a4028" strokeWidth="2.2" strokeLinecap="round" fill="none" />
            </>
          )}

          {/* upper lash lines */}
          <path d="M46.8 52.6 q4.2 -1.6 8.4 0" stroke="#6b4a33" strokeWidth="1.1" strokeLinecap="round" fill="none" opacity="0.75" />
          <path d="M64.8 52.6 q4.2 -1.6 8.4 0" stroke="#6b4a33" strokeWidth="1.1" strokeLinecap="round" fill="none" opacity="0.75" />

          {/* eyes */}
          <ellipse ref={eyeLRef} cx="51" cy="55" rx="4.2" ry="2.4" fill="#ffffff" stroke="#92765a" strokeWidth="0.8" />
          <ellipse ref={eyeRRef} cx="69" cy="55" rx="4.2" ry="2.4" fill="#ffffff" stroke="#92765a" strokeWidth="0.8" />
          <circle ref={pupilLRef} cx="51.5" cy="55" r="1.7" fill="#4a3220" />
          <circle ref={pupilRRef} cx="68.5" cy="55" r="1.7" fill="#4a3220" />
          <circle cx="50.8" cy="54.4" r="0.7" fill="#ffffff" />
          <circle cx="67.8" cy="54.4" r="0.7" fill="#ffffff" />

          {/* nose */}
          <path d="M60 58.5 q-2 5 1 6.5" stroke="#cf9a72" strokeWidth="1.4" strokeLinecap="round" fill="none" />

          {/* mouth: outer lips + inner cavity + tongue */}
          <ellipse ref={mouthRef} cx="60" cy="72.5" rx="6.2" ry="0.8" fill="#b05a63" />
          <ellipse ref={mouthOpenRef} cx="60" cy="72.5" rx="4.4" ry="0.8" fill="#571c29" />
          <ellipse ref={tongueRef} cx="60" cy="74.4" rx="2.8" ry="1.3" fill="#d97b8c" opacity="0" />
          {/* faint smile creases — female a touch more upturned */}
          {female ? (
            <>
              <path d="M53.5 69.5 q-2 2.8 -1.2 5.4" stroke="#c6946e" strokeWidth="0.9" fill="none" opacity="0.4" />
              <path d="M66.5 69.5 q2 2.8 1.2 5.4" stroke="#c6946e" strokeWidth="0.9" fill="none" opacity="0.4" />
              <path d="M54 71.8 q6 1.8 12 0" stroke="#8c4a56" strokeWidth="1" strokeLinecap="round" fill="none" opacity="0.55" />
            </>
          ) : (
            <>
              <path d="M53.5 69.5 q-2 2.8 -1.2 5.4" stroke="#c6946e" strokeWidth="0.9" fill="none" opacity="0.4" />
              <path d="M66.5 69.5 q2 2.8 1.2 5.4" stroke="#c6946e" strokeWidth="0.9" fill="none" opacity="0.4" />
              <path d="M54.5 71.5 q5.5 1.2 11 0" stroke="#8c4a56" strokeWidth="1" strokeLinecap="round" fill="none" opacity="0.5" />
            </>
          )}
        </g>

        {/* collar */}
        <path d="M48 98 q12 9 24 0" stroke="#e8e0d2" strokeWidth="1.6" fill="none" />
      </svg>
    </div>
  );
}
