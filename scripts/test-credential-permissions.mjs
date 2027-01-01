// Phase 1: credential APIs must refuse staff. Run against local test app only.
// Usage: BASE_URL=http://localhost:3100 STAFF_COOKIE="..." node scripts/test-credential-permissions.mjs
const base = process.env.BASE_URL || "http://localhost:3100";
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) throw new Error("Refusing non-localhost BASE_URL");
const cookie = process.env.STAFF_COOKIE || "";
if (!cookie) { console.log("SKIP: set STAFF_COOKIE to a staff session cookie"); process.exit(0); }
const headers = { cookie, "content-type": "application/json" };
let failed = 0;
async function check(name, path, init, expectStatus) {
  const res = await fetch(base + path, { ...init, headers });
  const ok = expectStatus.includes(res.status);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${res.status}`);
  if (!ok) failed++;
  return res;
}
const config = await check("staff GET config (no secrets)", "/api/admin/config", {}, [200]);
const body = await config.json().catch(() => ({}));
for (const key of ["paymentConfig", "emailConfig", "courierConfig", "storageConfig", "aiConfig"]) {
  const ok = body[key] == null;
  console.log(`${ok ? "PASS" : "FAIL"} staff config ${key} is null`);
  if (!ok) failed++;
}
await check("staff PATCH courierConfig refused", "/api/admin/config", { method: "PATCH", body: JSON.stringify({ courierConfig: {} }) }, [403]);
await check("staff reveal refused", "/api/admin/config/reveal/courier/steadfast-apiKey", {}, [403]);
await check("staff backups refused", "/api/admin/backups", {}, [403]);
await check("staff tracking settings refused", "/api/admin/settings/tracking", {}, [403]);
console.log(failed ? `${failed} FAILURES` : "ALL PASS");
process.exit(failed ? 1 : 0);
