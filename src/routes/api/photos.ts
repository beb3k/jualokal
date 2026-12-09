import { createFileRoute } from "@tanstack/react-router";
import { handlePhotoRequest } from "@/utils/photos.server";

export const Route = createFileRoute("/api/photos")({
  server: {
    handlers: {
      GET: ({ request }) => handlePhotoRequest(request),
      POST: ({ request }) => handlePhotoRequest(request),
      PATCH: ({ request }) => handlePhotoRequest(request),
      DELETE: ({ request }) => handlePhotoRequest(request),
    },
  },
});
