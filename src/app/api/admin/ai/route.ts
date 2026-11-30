import { errorResponse, HttpError } from "@/lib/server/user";
import { publicAiConfig, writeAiConfig, type AiConfigPatch } from "@/lib/server/ai-config";

export const dynamic = "force-dynamic";

/**
 * Write operations require ADMIN_TOKEN — except on loopback (local dev).
 * When ADMIN_TOKEN is unset and the request is NOT from localhost, writes are
 * refused: previously any host could rewrite the AI config (including API keys
 * and base URLs) when the token was unset. The bypass is loopback-only, not
 * "any host without a token".
 */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function isLoopbackRequest(req: Request): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(req.url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function assertAdmin(req: Request, write = false) {
  if (!write) return;
  const expected = process.env.ADMIN_TOKEN;
  if (expected) {
    if (req.headers.get("x-admin-token") !== expected) throw new HttpError(401, "Admin token required", "admin_unauthorized");
    return;
  }
  if (!isLoopbackRequest(req)) throw new HttpError(401, "Admin token required", "admin_unauthorized");
}

/** GET → current AI provider config (API keys masked). */
export async function GET() {
  try {
    return Response.json({ config: publicAiConfig(), protected: !!process.env.ADMIN_TOKEN });
  } catch (e) {
    return errorResponse(e);
  }
}

/** PUT → merge a patch and persist. Omit apiKey to keep the stored one. */
export async function PUT(req: Request) {
  try {
    assertAdmin(req, true);
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") throw new HttpError(400, "JSON body required");
    writeAiConfig(body as AiConfigPatch);
    return Response.json({ config: publicAiConfig() });
  } catch (e) {
    return errorResponse(e);
  }
}
