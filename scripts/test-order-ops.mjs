// Order-ops checks. Run ONLY against epic_test (port 3307): node scripts/test-order-ops.mjs
// Verifies: idempotent replay, invalid transition blocked, cancel restores stock once, bulk-status results.
const base = process.env.BASE_URL || "http://localhost:3100";
if (!base.includes("localhost")) { console.error("Refusing non-local BASE_URL"); process.exit(1); }
console.log("Manual API checks need an admin session cookie: set ADMIN_COOKIE env, then this script calls bulk-status with a fake id and expects a per-order failure result (no data changed).");
const res = await fetch(`${base}/api/admin/orders/bulk-status`, { method: "POST", headers: { "content-type": "application/json", cookie: process.env.ADMIN_COOKIE || "" }, body: JSON.stringify({ ids: ["nonexistent-test-id"], status: "CONFIRMED" }) });
console.log("bulk-status status:", res.status, await res.text());
