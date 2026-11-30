import { errorResponse, HttpError } from "@/lib/server/user";
import { activateBank, getBankDetail, importBank, listBanks } from "@/lib/server/bank-service";
import { ensureSeed } from "@/lib/server/seed";

export const dynamic = "force-dynamic";

/**
 * Write operations require ADMIN_TOKEN — except on loopback (local dev).
 * When ADMIN_TOKEN is unset and the request is NOT from localhost, writes are
 * refused: previously any host could import/activate banks when the token was
 * unset, because .env.example shipped it commented out. The bypass is
 * loopback-only, not "any host without a token".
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

function onError(e: unknown) {
  return errorResponse(e);
}

export async function GET(req: Request) {
  try {
    await ensureSeed();
    const id = new URL(req.url).searchParams.get("id");
    if (id) return Response.json(await getBankDetail(Number(id)));
    return Response.json({ banks: await listBanks(), protected: !!process.env.ADMIN_TOKEN });
  } catch (e) {
    return onError(e);
  }
}

export async function POST(req: Request) {
  try {
    assertAdmin(req, true);
    const body = (await req.json().catch(() => ({}))) as { bank?: unknown; activate?: boolean };
    const result = await importBank(body.bank ?? body, body.activate === true);
    return Response.json(result, { status: 201 });
  } catch (e) {
    return onError(e);
  }
}

export async function PUT(req: Request) {
  try {
    assertAdmin(req, true);
    const body = (await req.json().catch(() => ({}))) as { id?: number };
    if (!body.id || !Number.isInteger(body.id)) throw new HttpError(400, "id required", "invalid_id");
    return Response.json(await activateBank(body.id));
  } catch (e) {
    return onError(e);
  }
}
