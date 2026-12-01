import { errorResponse, HttpError } from "@/lib/server/user";
import { getUsageSummary } from "@/lib/server/ai-usage";

export const dynamic = "force-dynamic";

/**
 * Usage data is a protected read: when ADMIN_TOKEN is set, the matching
 * x-admin-token header is required; when it is unset, only loopback
 * (local dev) may read it. Previously any host could read usage when the
 * token was unset — the same hole #24 closed for admin writes.
 */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function isLoopbackRequest(req: Request): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(req.url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function assertAdmin(req: Request) {
  const expected = process.env.ADMIN_TOKEN;
  if (expected) {
    if (req.headers.get("x-admin-token") !== expected) throw new HttpError(401, "Admin token required", "admin_unauthorized");
    return;
  }
  if (!isLoopbackRequest(req)) throw new HttpError(401, "Admin token required", "admin_unauthorized");
}

/** GET → aggregated consumption per AI service + the 20 most recent calls. */
export async function GET(req: Request) {
  try {
    assertAdmin(req);
    const summary = await getUsageSummary();
    return Response.json(summary);
  } catch (e) {
    return errorResponse(e);
  }
}
