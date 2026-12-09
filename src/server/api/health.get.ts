import { defineHandler } from "nitro";

export default defineHandler(() =>
  Response.json({ ok: true }, { headers: { "cache-control": "no-store" } }),
);
