import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Browser } from "@playwright/test";
import sharp from "sharp";
import { signIn } from "./emulator-member";

function getFreePort(): Promise<number> {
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

async function waitForServer(url: string, child: ChildProcess, getLogs: () => string) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited early with code ${child.exitCode}:\n${getLogs()}`);
    }
    try {
      const res = await fetch(url);
      if (res.status > 0) return;
    } catch {
      // Server not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for server at ${url}:\n${getLogs()}`);
}

async function stopChild(child: ChildProcess) {
  if (child.exitCode !== null || !child.pid) return;
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
        stdio: "ignore",
      });
      killer.on("close", () => resolve());
      killer.on("error", () => resolve());
    });
    return;
  }
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
      resolve();
    }, 3_000);
  });
}

async function startConfiguredServer(extraEnv: Record<string, string>) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const photoDir = join(tmpdir(), `jualokal-proxy-test-${randomUUID()}`);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VITE_FIREBASE_USE_EMULATORS: "true",
    VITE_FIREBASE_PROJECT_ID: "demo-jualokal",
    VITE_FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
    VITE_FIREBASE_FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
    FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
    CLOUDINARY_URL: "",
    JUALOKAL_PHOTO_DIRECTORY: photoDir,
    ...extraEnv,
  };

  let logs = "";
  const viteArgs = ["vite", "dev", "--host", "127.0.0.1", "--port", String(port), "--strictPort"];
  const command = process.platform === "win32" ? "cmd.exe" : "npx";
  const args = process.platform === "win32" ? ["/c", "npx", ...viteArgs] : viteArgs;
  const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout?.on("data", (chunk) => {
    logs += chunk.toString();
  });
  child.stderr?.on("data", (chunk) => {
    logs += chunk.toString();
  });

  await waitForServer(`${baseUrl}/api/health`, child, () => logs);
  return {
    baseUrl,
    stop: async () => {
      await stopChild(child);
      await rm(photoDir, { recursive: true, force: true });
    },
  };
}

test("GET /api/health returns 200 JSON with cache-control no-store and unset proxy secret allows local requests", async ({
  request,
}) => {
  const health = await request.get("/api/health");
  expect(health.status()).toBe(200);
  expect(health.headers()["content-type"]).toContain("application/json");
  expect(health.headers()["cache-control"]).toContain("no-store");
  expect(await health.json()).toEqual({ ok: true });

  const home = await request.get("/");
  expect(home.status()).toBe(200);
  expect(home.headers()["x-robots-tag"]).toBeUndefined();
  expect(health.headers()["x-robots-tag"]).toBeUndefined();

  const photos = await request.get("/api/photos");
  expect(photos.status()).toBe(401);
});

test("JUALOKAL_PROXY_SECRET enforces header on page and API routes while exempting health and orders-expiry", async () => {
  const proxySecret = "test-proxy-secret-value";
  const cronSecret = "test-cron-secret-value";
  const server = await startConfiguredServer({
    JUALOKAL_PROXY_SECRET: proxySecret,
    JUALOKAL_CRON_SECRET: cronSecret,
    VITE_FIREBASE_USE_EMULATORS: "false",
  });

  try {
    const health = await fetch(`${server.baseUrl}/api/health`);
    expect(health.status).toBe(200);
    expect(health.headers.get("content-type")).toContain("application/json");
    expect(health.headers.get("cache-control")).toContain("no-store");
    expect(await health.json()).toEqual({ ok: true });

    expect((await fetch(`${server.baseUrl}/`)).status).toBe(403);
    expect(
      (
        await fetch(`${server.baseUrl}/`, {
          headers: { "X-Jualokal-Proxy-Secret": "wrong-secret" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${server.baseUrl}/`, {
          headers: { "X-Jualokal-Proxy-Secret": proxySecret },
        })
      ).status,
    ).toBe(200);

    expect((await fetch(`${server.baseUrl}/api/photos`)).status).toBe(403);
    expect(
      (
        await fetch(`${server.baseUrl}/api/photos`, {
          headers: { "X-Jualokal-Proxy-Secret": proxySecret },
        })
      ).status,
    ).toBe(401);

    const expiryUnauth = await fetch(`${server.baseUrl}/api/orders-expiry`, { method: "POST" });
    expect(expiryUnauth.status).toBe(401);

    const expiryAuth = await fetch(`${server.baseUrl}/api/orders-expiry`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cronSecret}` },
    });
    expect(expiryAuth.status).toBe(200);
    expect(await expiryAuth.json()).toMatchObject({ ok: true });
  } finally {
    await server.stop();
  }
});

test("photo write requests accept JUALOKAL_PUBLIC_ORIGIN and reject unrecognized origins", async ({
  browser,
}) => {
  const server = await startConfiguredServer({
    JUALOKAL_PUBLIC_ORIGIN: "https://jualokal.com",
  });
  const context = await browser.newContext({ baseURL: server.baseUrl });
  try {
    await signIn(context);
    const cookie = (await context.cookies()).find((c) => c.name === "__session")?.value;
    expect(cookie).toBeTruthy();
    const png = await sharp({
      create: { width: 64, height: 64, channels: 3, background: "teal" },
    })
      .png()
      .toBuffer();

    const photoRequest = (
      path: string,
      method: "POST" | "PATCH" | "DELETE",
      origin: string,
      body?: Uint8Array<ArrayBuffer>,
    ) =>
      fetch(`${server.baseUrl}${path}`, {
        method,
        headers: {
          Cookie: `__session=${cookie}`,
          Origin: origin,
          ...(body ? { "Content-Type": "image/png" } : {}),
        },
        body,
      });

    const pngBody = new Uint8Array(png);
    expect((await photoRequest("/api/photos", "POST", "https://evil.example", pngBody)).status).toBe(403);

    const allowedPost = await photoRequest("/api/photos", "POST", "https://jualokal.com", pngBody);
    expect(allowedPost.status).toBe(201);
    const { id } = (await allowedPost.json()) as { id: string };

    expect((await photoRequest(`/api/photos?id=${id}`, "PATCH", "https://evil.example")).status).toBe(403);
    expect((await photoRequest(`/api/photos?id=${id}`, "PATCH", "https://jualokal.com")).status).toBe(204);
    expect((await photoRequest(`/api/photos?id=${id}`, "PATCH", server.baseUrl)).status).toBe(204);

    expect((await photoRequest(`/api/photos?id=${id}`, "DELETE", "https://evil.example")).status).toBe(403);
    expect((await photoRequest(`/api/photos?id=${id}`, "DELETE", "https://jualokal.com")).status).toBe(204);
  } finally {
    await context.close();
    await server.stop();
  }
});

async function signInAndCaptureSessionCookie(
  browser: Browser,
  baseURL: string,
  forwardedProto?: string,
) {
  const email = `session-proto-${randomUUID()}@example.com`;
  const password = "correct-password";
  const signup = await fetch(
    "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    },
  );
  expect(signup.ok).toBe(true);

  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  const origin = new URL(baseURL).origin;
  if (forwardedProto) {
    await page.route(`${origin}/**`, async (route) => {
      const headers = { ...route.request().headers(), "x-forwarded-proto": forwardedProto };
      await route.continue({ headers });
    });
  }

  let sessionSetCookie: string | undefined;
  page.on("response", async (response) => {
    if (!response.url().startsWith(origin)) return;
    const headers = await response.headersArray();
    for (const h of headers) {
      if (h.name.toLowerCase() === "set-cookie" && h.value.startsWith("__session=")) {
        sessionSetCookie = h.value;
      }
    }
  });

  try {
    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect.poll(() => sessionSetCookie, { timeout: 15_000 }).toBeTruthy();
    return sessionSetCookie!;
  } finally {
    await context.close();
  }
}

test("session creation honors x-forwarded-proto for the __session Secure cookie attribute", async ({
  browser,
}) => {
  const baseURL = test.info().project.use.baseURL!;

  const localCookie = await signInAndCaptureSessionCookie(browser, baseURL);
  expect(localCookie).toContain("HttpOnly");
  expect(localCookie).not.toMatch(/;\s*Secure\b/i);

  const httpsCookie = await signInAndCaptureSessionCookie(browser, baseURL, "https");
  expect(httpsCookie).toMatch(/;\s*Secure\b/i);

  const chainedProxyCookie = await signInAndCaptureSessionCookie(browser, baseURL, "https, http");
  expect(chainedProxyCookie).toMatch(/;\s*Secure\b/i);
});

test("JUALOKAL_NOINDEX=true adds X-Robots-Tag: noindex to responses", async () => {
  const server = await startConfiguredServer({
    JUALOKAL_NOINDEX: "true",
  });

  try {
    const home = await fetch(`${server.baseUrl}/`);
    expect(home.status).toBe(200);
    expect(home.headers.get("x-robots-tag")).toBe("noindex");

    const health = await fetch(`${server.baseUrl}/api/health`);
    expect(health.status).toBe(200);
    expect(health.headers.get("x-robots-tag")).toBe("noindex");

    const photos = await fetch(`${server.baseUrl}/api/photos`);
    expect(photos.status).toBe(401);
    expect(photos.headers.get("x-robots-tag")).toBe("noindex");
  } finally {
    await server.stop();
  }
});
