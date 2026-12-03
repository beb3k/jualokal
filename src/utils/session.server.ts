import { getCookie, deleteCookie } from "@tanstack/react-start/server";
import { getAdminAuth } from "./firebase.server";

export const SESSION_COOKIE = "__session";

// Returns the signed-in member's Firebase user, or null when the session cookie
// is missing, expired, or revoked by sign-out.
export async function getSessionUser() {
  const sessionCookie = getCookie(SESSION_COOKIE);
  if (!sessionCookie) return null;

  try {
    const decoded = await getAdminAuth().verifySessionCookie(sessionCookie, true);
    return { id: decoded.uid, email: decoded.email ?? "" };
  } catch {
    deleteCookie(SESSION_COOKIE, { path: "/" });
    return null;
  }
}
