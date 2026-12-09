import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.PLAYWRIGHT_PORT ?? 5173);

export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  reporter: "line",
  globalTeardown: "./tests/clean-photo-storage.ts",
  timeout: 60_000,
  use: {
    baseURL: `http://localhost:${port}`,
    launchOptions: {
      args: ["--force-prefers-reduced-motion=reduce"],
    },
    trace: "retain-on-failure",
  },
  webServer: {
    env: {
      VITE_FIREBASE_USE_EMULATORS: "true",
      VITE_FIREBASE_PROJECT_ID: "demo-jualokal",
      VITE_FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
      VITE_FIREBASE_FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
      CLOUDINARY_URL: "",
      JUALOKAL_PHOTO_DIRECTORY: join(tmpdir(), `jualokal-photo-test-${randomUUID()}`),
    },
    command: `npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
  },
  projects: [
    {
      name: "phone",
      use: { ...devices["Pixel 5"] },
    },
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
