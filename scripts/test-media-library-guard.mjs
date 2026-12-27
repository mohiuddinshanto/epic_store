// Storage fallback safety:
// - missing config lists UPLOADS_DIR/products only (outside deployment)
// - no default folder inside the app/deployment
// - undecryptable/invalid config (possibly S3) never switches to local
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const storage = await readFile(new URL("../api/lib/storage.ts", import.meta.url), "utf8");
const listImages = storage.slice(storage.indexOf("export async function listImages"));
assert.ok(!storage.includes('join(process.cwd(), "public", "uploads")'), "deployment-internal uploads default still present");
assert.ok(storage.includes("export function safeUploadsRoot"), "safeUploadsRoot missing");
assert.ok(storage.includes("UPLOADS_DIR is not set to an absolute path outside the deployment"), "clear UPLOADS_DIR error missing");
assert.ok(storage.includes('segments.includes("hbuilds")') || storage.includes("isPersistentLocalStoragePath(root)"), "hbuilds/public_html guard missing");
assert.ok(listImages.includes('join(safeUploadsRoot(), "products")'), "listImages must use UPLOADS_DIR/products");
assert.ok(storage.includes('status: "undecryptable"'), "undecryptable state missing");
assert.ok(listImages.includes("Refusing to switch storage silently"), "S3 silent-switch guard missing");
assert.ok(!storage.includes("catch { parsed = undefined; }"), "decrypt failure must not fall back silently");
console.log("PASS storage fallback: UPLOADS_DIR only, no deployment folder, no silent S3 switch");
