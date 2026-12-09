import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import { createServer } from "node:net";
import worker from "../cloudflare/worker.mjs";

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not allocate a free port.")));
        return;
      }
      server.close((err) => (err ? reject(err) : resolve(address.port)));
    });
  });
}

async function stopChild(child) {
  if (child.exitCode !== null || !child.pid) return;
  if (process.platform === "win32") {
    await new Promise((resolve) => {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
      killer.on("close", () => resolve());
      killer.on("error", () => resolve());
    });
    return;
  }
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    child.once("exit", () => resolve());
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
      resolve();
    }, 3_000);
  });
}

function startUpstreamServer(port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString("utf8");

      if (req.url === "/set-cookie") {
        res.writeHead(200, {
          "content-type": "application/json",
          "set-cookie": [
            "__session=test-session-value; Path=/; HttpOnly; SameSite=Lax; Secure",
            "jualokal_test=1; Path=/",
          ],
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (req.url === "/redirect") {
        res.writeHead(302, {
          location: "https://res.cloudinary.com/demo/signed-photo.webp?sig=test123",
          "cache-control": "private, no-store",
        });
        res.end();
        return;
      }

      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body,
        }),
      );
    });
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

async function waitForWorker(baseUrl, child, getLogs) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`wrangler dev exited early with code ${child.exitCode}:\n${getLogs()}`);
    }
    try {
      const res = await fetch(`${baseUrl}/__ping`);
      if (res.status === 200) return;
    } catch {
      // Worker not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for wrangler dev at ${baseUrl}:\n${getLogs()}`);
}

async function main() {
  const proxySecret = "test-worker-proxy-secret";

  // Verify missing upstream config fails with 5xx without leaking secret values.
  const missingRes = await worker.fetch(new Request("https://jualokal.com/"), {
    UPSTREAM_ORIGIN: "",
    JUALOKAL_PROXY_SECRET: proxySecret,
  });
  const missingText = await missingRes.text();
  assert.equal(missingRes.status, 502);
  assert.ok(!missingText.includes(proxySecret), "Error response must not leak proxy secret.");

  const upstreamPort = await getFreePort();
  const workerPort = await getFreePort();
  const upstreamOrigin = `http://127.0.0.1:${upstreamPort}`;
  const workerBaseUrl = `http://127.0.0.1:${workerPort}`;

  const upstream = await startUpstreamServer(upstreamPort);
  let logs = "";
  const wranglerArgs = [
    "wrangler",
    "dev",
    "-c",
    "cloudflare/wrangler.jsonc",
    "--ip",
    "127.0.0.1",
    "--port",
    String(workerPort),
    "--var",
    `UPSTREAM_ORIGIN:${upstreamOrigin}`,
    "--var",
    `JUALOKAL_PROXY_SECRET:${proxySecret}`,
  ];
  const command = process.platform === "win32" ? "cmd.exe" : "npx";
  const args = process.platform === "win32" ? ["/c", "npx", "--yes", ...wranglerArgs] : ["--yes", ...wranglerArgs];
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
  child.stdout?.on("data", (chunk) => {
    logs += chunk.toString();
  });
  child.stderr?.on("data", (chunk) => {
    logs += chunk.toString();
  });

  try {
    await waitForWorker(workerBaseUrl, child, () => logs);

    // 1. GET with query string, Cookie, Accept, forwarded headers, and proxy secret.
    const getRes = await fetch(`${workerBaseUrl}/api/check?foo=bar&n=2`, {
      headers: {
        Cookie: "__session=abc123",
        Accept: "application/json",
      },
    });
    assert.equal(getRes.status, 200);
    const getEcho = await getRes.json();
    assert.equal(getEcho.method, "GET");
    assert.equal(getEcho.url, "/api/check?foo=bar&n=2");
    assert.equal(getEcho.headers["x-jualokal-proxy-secret"], proxySecret);
    assert.equal(getEcho.headers["x-forwarded-host"], `127.0.0.1:${workerPort}`);
    assert.equal(getEcho.headers["x-forwarded-proto"], "http");
    assert.equal(getEcho.headers.cookie, "__session=abc123");
    assert.equal(getEcho.headers.accept, "application/json");

    // 2. POST with body, Origin, Content-Type, Cookie.
    const postRes = await fetch(`${workerBaseUrl}/api/photos?purpose=listing`, {
      method: "POST",
      headers: {
        Origin: "https://jualokal.com",
        Cookie: "__session=abc123",
        "Content-Type": "application/octet-stream",
      },
      body: "photo-payload-bytes",
    });
    assert.equal(postRes.status, 200);
    const postEcho = await postRes.json();
    assert.equal(postEcho.method, "POST");
    assert.equal(postEcho.url, "/api/photos?purpose=listing");
    assert.equal(postEcho.headers.origin, "https://jualokal.com");
    assert.equal(postEcho.headers.cookie, "__session=abc123");
    assert.equal(postEcho.headers["content-type"], "application/octet-stream");
    assert.equal(postEcho.headers["x-jualokal-proxy-secret"], proxySecret);
    assert.equal(postEcho.body, "photo-payload-bytes");

    // 3. Set-Cookie pass-through (multiple cookies preserved intact).
    const cookieRes = await fetch(`${workerBaseUrl}/set-cookie`);
    assert.equal(cookieRes.status, 200);
    const setCookies = cookieRes.headers.getSetCookie();
    assert.ok(
      setCookies.some((c) => c.includes("__session=test-session-value") && c.includes("Secure")),
      `Expected __session Secure cookie, got: ${JSON.stringify(setCookies)}`,
    );
    assert.ok(
      setCookies.some((c) => c.includes("jualokal_test=1")),
      `Expected second Set-Cookie header, got: ${JSON.stringify(setCookies)}`,
    );

    // 4. 302 redirect preserved intact without being followed by the Worker.
    const redirectRes = await fetch(`${workerBaseUrl}/redirect`, { redirect: "manual" });
    assert.equal(redirectRes.status, 302);
    assert.equal(
      redirectRes.headers.get("location"),
      "https://res.cloudinary.com/demo/signed-photo.webp?sig=test123",
    );

    console.log("Cloudflare Worker reverse proxy verification passed.");
  } finally {
    await stopChild(child);
    await new Promise((resolve) => upstream.close(resolve));
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
