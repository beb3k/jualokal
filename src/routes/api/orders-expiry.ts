import { createFileRoute } from "@tanstack/react-router";
import { useFirebaseEmulators } from "@/utils/firebase-config";
import { sweepOverdueOrders } from "@/utils/order-lifecycle.server";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

async function handleExpirySweep(request: Request): Promise<Response> {
  const configuredSecret = process.env.JUALOKAL_CRON_SECRET?.trim();
  if (!useFirebaseEmulators && configuredSecret) {
    const authHeader = request.headers.get("authorization") ?? "";
    if (authHeader !== `Bearer ${configuredSecret}`) {
      return jsonResponse({ ok: false, message: "Unauthorized." }, 401);
    }
  }

  let nowMs = Date.now();
  if (useFirebaseEmulators && request.method === "POST") {
    try {
      const body = (await request.json()) as { nowMs?: unknown };
      if (typeof body?.nowMs === "number" && Number.isFinite(body.nowMs)) {
        nowMs = body.nowMs;
      }
    } catch {
      // Empty or non-JSON body defaults to current server clock.
    }
  }

  try {
    const summary = await sweepOverdueOrders(nowMs);
    return jsonResponse({ ok: true, nowMs, ...summary });
  } catch (error) {
    return jsonResponse(
      {
        ok: false,
        message:
          error instanceof Error
            ? error.message
            : "Could not sweep overdue orders.",
      },
      500,
    );
  }
}

export const Route = createFileRoute("/api/orders-expiry")({
  server: {
    handlers: {
      POST: ({ request }) => handleExpirySweep(request),
    },
  },
});
