import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";

const IMAGE = "jualokal-smoke:local";
const CONTAINER_NAME = `jualokal-smoke-${randomBytes(4).toString("hex")}`;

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

function runDocker(args, inherit = false) {
  const result = spawnSync("docker", args, {
    stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
    throw new Error(`docker ${args[0]} failed (exit ${result.status})${detail ? `:\n${detail}` : ""}`);
  }
  return result.stdout?.trim() ?? "";
}

function isContainerRunning(name) {
  try {
    return execFileSync("docker", ["inspect", "-f", "{{.State.Running}}", name], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim() === "true";
  } catch {
    return false;
  }
}

function getContainerLogs(name) {
  const logs = spawnSync("docker", ["logs", name], { encoding: "utf8" });
  return [logs.stdout, logs.stderr].filter(Boolean).join("\n").trim();
}

async function waitForHealth(baseUrl, containerName) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (!isContainerRunning(containerName)) {
      throw new Error(`Container ${containerName} exited early:\n${getContainerLogs(containerName)}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.status === 200) return res;
    } catch {
      // Server not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `Timed out waiting for ${baseUrl}/api/health:\n${getContainerLogs(containerName)}`,
  );
}

async function main() {
  const hostPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${hostPort}`;

  console.log(`Building container image ${IMAGE}...`);
  runDocker(
    [
      "build",
      "--build-arg",
      "VITE_FIREBASE_USE_EMULATORS=true",
      "--build-arg",
      "VITE_FIREBASE_PROJECT_ID=demo-jualokal",
      "-t",
      IMAGE,
      ".",
    ],
    true,
  );

  try {
    console.log(`Starting temporary container ${CONTAINER_NAME} on ${baseUrl}...`);
    runDocker(["run", "-d", "--name", CONTAINER_NAME, "-p", `127.0.0.1:${hostPort}:8080`, IMAGE]);

    const health = await waitForHealth(baseUrl, CONTAINER_NAME);
    const healthBody = await health.json();
    if (!healthBody || healthBody.ok !== true) {
      throw new Error(`Unexpected /api/health body: ${JSON.stringify(healthBody)}`);
    }
    console.log(`GET /api/health -> ${health.status} ${JSON.stringify(healthBody)}`);

    const home = await fetch(`${baseUrl}/`);
    if (home.status !== 200) {
      throw new Error(`GET / returned HTTP ${home.status}, expected 200.`);
    }
    console.log(`GET / -> ${home.status}`);
    console.log("Container smoke check passed.");
  } finally {
    spawnSync("docker", ["rm", "-f", CONTAINER_NAME], { stdio: "ignore" });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
