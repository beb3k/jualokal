import { timingSafeEqual } from "node:crypto";
import { defineMiddleware } from "nitro";

function matchesSecret(expected: string, actual: string | null): boolean {
  if (!actual) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}

export default defineMiddleware((event) => {
  const secret = process.env.JUALOKAL_PROXY_SECRET?.trim();
  if (!secret) return;
  const { pathname } = event.url;
  const { method } = event.req;
  if (
    (method === "GET" && pathname === "/api/health") ||
    (method === "POST" && pathname === "/api/orders-expiry")
  ) {
    return;
  }
  if (!matchesSecret(secret, event.req.headers.get("x-jualokal-proxy-secret"))) {
    return new Response("Forbidden.", { status: 403 });
  }
});
