import { defineHandler } from "nitro";
import { fetchViteEnv } from "nitro/vite/runtime";

// Nitro needs an explicit dev route for image requests to reach the signed-in photo handler.
export default defineHandler(({ req }) => fetchViteEnv("ssr", req));
