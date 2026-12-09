export default {
  async fetch(request, env) {
    const rawOrigin = env?.UPSTREAM_ORIGIN?.trim();
    if (!rawOrigin) {
      return new Response("Upstream origin is not configured.", { status: 502 });
    }

    let upstreamBase;
    try {
      upstreamBase = new URL(rawOrigin);
      if (upstreamBase.protocol !== "http:" && upstreamBase.protocol !== "https:") {
        throw new Error("Unsupported protocol");
      }
    } catch {
      return new Response("Upstream origin is invalid.", { status: 502 });
    }

    const incomingUrl = new URL(request.url);
    const targetUrl = new URL(upstreamBase.origin);
    targetUrl.pathname = incomingUrl.pathname;
    targetUrl.search = incomingUrl.search;

    const headers = new Headers(request.headers);
    headers.delete("host");
    headers.set("x-forwarded-host", incomingUrl.host);
    headers.set("x-forwarded-proto", incomingUrl.protocol.slice(0, -1));

    const proxySecret = env?.JUALOKAL_PROXY_SECRET?.trim();
    if (proxySecret) {
      headers.set("x-jualokal-proxy-secret", proxySecret);
    } else {
      headers.delete("x-jualokal-proxy-secret");
    }

    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    try {
      const upstreamResponse = await fetch(targetUrl.toString(), {
        method: request.method,
        headers,
        body: hasBody ? request.body : undefined,
        redirect: "manual",
      });

      return new Response(upstreamResponse.body, {
        status: upstreamResponse.status,
        statusText: upstreamResponse.statusText,
        headers: upstreamResponse.headers,
      });
    } catch {
      return new Response("Upstream service unavailable.", { status: 502 });
    }
  },
};
