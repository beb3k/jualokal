import { definePlugin } from "nitro";

export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook("response", (res) => {
    if (process.env.JUALOKAL_NOINDEX === "true") {
      res.headers.set("X-Robots-Tag", "noindex");
    }
  });
});
