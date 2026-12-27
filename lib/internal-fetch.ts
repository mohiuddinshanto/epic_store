import { gunzipSync } from "node:zlib";
import { proxyRequest, startApiServer } from "./api-bridge";

/**
 * Server-side JSON read from the Express API through the in-process bridge.
 *
 * Do not fetch our own public/internal HTTP origin here: on managed hosts
 * (Hostinger) the app does not listen on INTERNAL_API_URL/127.0.0.1:PORT in
 * a way server components can reach, which silently returned null and left
 * the storefront empty while the admin (browser fetch) worked.
 */
export async function fetchInternalJson<T>(path: string): Promise<T | null> {
  try {
    await startApiServer();
    const upstream = await proxyRequest(path, "GET", {
      accept: "application/json",
      "accept-encoding": "identity",
    }, null);
    if (upstream.status < 200 || upstream.status >= 300) return null;
    let body = upstream.body;
    while (body.length > 2 && body[0] === 0x1f && body[1] === 0x8b) {
      body = gunzipSync(body);
    }
    return JSON.parse(body.toString("utf8")) as T;
  } catch {
    return null;
  }
}
