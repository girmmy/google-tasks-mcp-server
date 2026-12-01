import fs from "node:fs";
import type { OAuth2Client } from "google-auth-library";
import { getAuthorizedClient } from "../auth.js";
import { TOKEN_PATH } from "../constants.js";

let cachedAuth: OAuth2Client | null = null;
let cachedTokenMtimeMs: number | null = null;

function tokenMtimeMs(): number | null {
  try {
    return fs.statSync(TOKEN_PATH).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Returns the shared authorized OAuth2Client, rebuilding it whenever token.json has
 * changed on disk since it was built. MCP clients keep this process alive for days, so
 * without the check a re-authorization (e.g. after Google expires the refresh token) had
 * no effect until the whole client app was restarted -- the server kept retrying the dead
 * token it loaded at startup. One stat per call is cheap next to the API round trip. Our
 * own refresh writes also bump the mtime; that just costs one rebuild from a fresh token.
 */
export function getSharedAuth(): OAuth2Client {
  const mtime = tokenMtimeMs();
  if (!cachedAuth || mtime !== cachedTokenMtimeMs) {
    cachedAuth = getAuthorizedClient();
    cachedTokenMtimeMs = mtime;
  }
  return cachedAuth;
}
