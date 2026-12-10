import { createFileRoute } from "@tanstack/react-router";

import { ComicPage } from "@/components/comic/comic-page";
import comicStyles from "../components/comic/comic.css?url";

export const Route = createFileRoute("/comic")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "The First Photo · Jualokal" },
      {
        name: "description",
        content:
          "A scrolling comic about one secondhand camera, a nearby handover and a payment that waits until both people confirm.",
      },
    ],
    links: [
      { rel: "preload", href: "/comic/motion/window-ground.webp", as: "image" },
      { rel: "stylesheet", href: comicStyles },
    ],
  }),
  component: ComicPage,
});
