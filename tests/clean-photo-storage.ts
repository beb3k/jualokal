import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import type { FullConfig } from "@playwright/test";

export default async function cleanPhotoStorage(config: FullConfig) {
  const directory = config.webServer?.env?.JUALOKAL_PHOTO_DIRECTORY;
  if (
    directory &&
    dirname(resolve(directory)) === resolve(tmpdir()) &&
    /^jualokal-photo-test-[a-f0-9-]{36}$/.test(basename(directory))
  ) {
    await rm(directory, { recursive: true, force: true });
  }
}
