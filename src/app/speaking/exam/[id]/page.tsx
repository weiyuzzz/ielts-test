import { headers } from "next/headers";
import { getCurrentUser } from "@/lib/server/user";
import { capabilities } from "@/lib/ai/registry";
import { isSafariUserAgent } from "@/lib/audio/user-agent";
import { ExamRunner } from "./exam-runner";

export const dynamic = "force-dynamic";

export default async function ExamPage({ params }: PageProps<"/speaking/exam/[id]">) {
  const { id } = await params;
  const user = await getCurrentUser();
  const caps = capabilities();
  // Safari's Web Speech recognition ignores `continuous` and ends on every
  // pause, so the exam's per-question BrowserTranscriber restart loop
  // flickers the microphone indicator on/off for the whole exam (Safari,
  // 100% reproducible). Disable browser ASR on Safari: recordings are
  // still uploaded, and the server transcribes them when a server ASR
  // provider is configured (registry default chain openai -> tencent ->
  // browser). Without a server ASR provider there is no server
  // transcription — Safari answers are then recorded but untranscribed.
  const userAgent = (await headers()).get("user-agent") ?? "";
  const browserAsr = caps.asr?.location === "browser" && !isSafariUserAgent(userAgent);
  return (
    <ExamRunner
      sessionId={id}
      voice={user?.examinerVoice ?? "auto"}
      gender={user?.examinerGender === "male" ? "male" : "female"}
      modelId={user?.examinerModel ?? undefined}
      digitalHuman3d={user?.digitalHuman3d ?? true}
      showSubtitlesDefault={user?.showSubtitles ?? true}
      serverTts={caps.tts.location === "server"}
      ttsModel={caps.tts.model}
      ttsFormat={caps.tts.format}
      ttsConcurrency={caps.tts.concurrency}
      ttsStartGateMs={caps.tts.startGateMs}
      browserAsr={browserAsr}
      asrAvailable={!!caps.asr}
    />
  );
}
