/**
 * All exam timing / counts live here — never hard-code them in components.
 * A snapshot of the resolved config is stored on each exam session so that
 * later config changes never alter an in-flight or historical exam.
 */
export type SpeakingMode = "full" | "part1" | "part2" | "part3";

/**
 * How many topics a candidate may hand-pick per Part in the custom builder.
 * Part 1 mirrors the real test's 3-topic structure; Part 2/3 allow two sets so a
 * learner can drill two cue cards or two discussions back to back.
 */
export const CUSTOM_TOPIC_LIMITS: Record<1 | 2 | 3, number> = { 1: 3, 2: 2, 3: 2 };

/**
 * Hand-picked topics for a custom mock test ("Build a custom mock test" in the
 * learning library). Only the parts enabled by `mode` are read; each enabled
 * part must name 1..CUSTOM_TOPIC_LIMITS[n] topics. Several topics in a part run
 * as several sets back to back (two cue cards, two discussions, …).
 */
export interface CustomSelection {
  part1?: string[];
  part2?: string[];
  part3?: string[];
}

export interface SpeakingExamConfig {
  mode: SpeakingMode;
  /** IELTS Speaking: Part 1 = 3 topics (1 evergreen + 2 seasonal), 10–11 short questions. */
  part1: {
    enabled: boolean;
    /** Number of seasonal topics drawn from the active bank (plus one evergreen topic). */
    seasonalTopics: number;
    evergreenQuestions: number;
    questionsPerTopic: number;
    answerSeconds: number;
    budgetSeconds: number;
  };
  part2: { enabled: boolean; prepSeconds: number; answerSeconds: number; budgetSeconds: number };
  part3: {
    enabled: boolean;
    questions: number;
    answerSeconds: number;
    budgetSeconds: number;
    /** Max follow-ups for the whole Part 3 */
    maxFollowUps: number;
    /** Answers with fewer words than this get a probing follow-up (practice mode only) */
    shortAnswerWords: number;
    /** Allow the LLM to ask follow-ups on substantive answers too (practice mode only) */
    llmFollowUpsOnSubstantive: boolean;
  };
  /** Whole-test budget is derived, never stored: it is the sum of the enabled
   * part budgets (see exam-service.ts). A hand-written total drifted out of
   * sync with the parts (840 vs 900) and nothing ever read it, so the field
   * was deleted (audit #29) instead of kept as a second source of truth. */
  /**
   * Self-selected practice (the topic picker in the learning library) runs
   * untimed: no per-part clock, no answer/prep countdown and no auto-advance.
   * Absent/false means the normal timed behaviour — this keeps every formal
   * mock and every session created before this field existed unchanged.
   */
  untimed?: boolean;
  /** Candidate may finish an answer early after this many seconds */
  minFinishSeconds: number;
  /** Answers shorter than this (ms) are treated as "no response" */
  noResponseMs: number;
  maxRepeatsPerQuestion: number;
  allowRerecord: boolean;
  showTranscriptLive: boolean;
  maxUploadBytes: number;
}

const BASE: Omit<SpeakingExamConfig, "mode"> = {
  // Simon / IELTS Speaking test format: Part 1 4–5 min (10–11 questions over 3
  // topics), Part 2 3–4 min (1 min prep + 2 min talk), Part 3 4–5 min (3–6 questions).
  // `budgetSeconds` is the UPPER bound of each part's official range, EXCEPT
  // Part 1: 360s is a deliberate 1-minute extension over the official 300s
  // maximum (decision 2026-11-30, Issue #30 — keep 360s for practice comfort).
  // When a part's budget runs out the examiner moves to the next part (the
  // real test is strictly timed).
  part1: { enabled: true, seasonalTopics: 2, evergreenQuestions: 3, questionsPerTopic: 4, answerSeconds: 30, budgetSeconds: 360 },
  part2: { enabled: true, prepSeconds: 60, answerSeconds: 120, budgetSeconds: 240 },
  part3: {
    enabled: true,
    questions: 4,
    answerSeconds: 60,
    budgetSeconds: 300,
    maxFollowUps: 2,
    shortAnswerWords: 25,
    llmFollowUpsOnSubstantive: true,
  },
  minFinishSeconds: 5,
  noResponseMs: 1500,
  maxRepeatsPerQuestion: 1,
  allowRerecord: false,
  showTranscriptLive: false,
  maxUploadBytes: 24 * 1024 * 1024,
};

export function resolveConfig(mode: SpeakingMode): SpeakingExamConfig {
  const c: SpeakingExamConfig = structuredClone({ ...BASE, mode });
  if (mode !== "full") {
    c.part1.enabled = mode === "part1";
    c.part2.enabled = mode === "part2";
    c.part3.enabled = mode === "part3";
    c.allowRerecord = true;
    c.maxRepeatsPerQuestion = 3;
    if (mode === "part1") {
      c.part1.seasonalTopics = 1;
      c.part1.questionsPerTopic = 4;
    }
  }
  return c;
}

export const SPEAKING_MODES: { mode: SpeakingMode; title: string; description: string; minutes: string }[] = [
  { mode: "full", title: "Full mock test", description: "Part 1 → Part 2 → Part 3 under exam timing, one attempt per question.", minutes: "11–14 min" },
  { mode: "part1", title: "Part 1 practice", description: "Short questions on a familiar topic. Re-record allowed.", minutes: "3–4 min" },
  { mode: "part2", title: "Part 2 practice", description: "Cue card, 1 minute preparation, up to 2 minutes speaking.", minutes: "3–4 min" },
  { mode: "part3", title: "Part 3 practice", description: "Abstract discussion questions with examiner follow-ups.", minutes: "4–5 min" },
];

export const EXAMINER_NAMES = ["Daniel", "Sarah", "James", "Emma"];

/**
 * Examiner identity is gendered so the visual digital human, the voice and the
 * spoken name always belong to the same person. `examinerName` is drawn from
 * the pool matching the session's frozen gender.
 */
export const EXAMINER_NAMES_BY_GENDER: Record<"male" | "female", string[]> = {
  male: ["Daniel", "James", "Oliver"],
  female: ["Sarah", "Emma", "Charlotte"],
};
