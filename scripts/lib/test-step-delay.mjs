// Test-only step delay for observing maintenance states in the browser
// checklist (items 3, 4, 12) when a backup finishes too fast to see.
//
// Off by default. Even when EPIC_TEST_STEP_DELAY_MS is set, the delay is
// applied only when DATABASE_URL points at a database whose name ends in
// "_test", so it cannot be enabled against a production database by
// setting the variable alone.

export function testStepDelayMs(env = process.env) {
  const raw = Number(env.EPIC_TEST_STEP_DELAY_MS || 0);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  let database = "";
  try {
    database = decodeURIComponent(new URL(env.DATABASE_URL || "").pathname.replace(/^\//, ""));
  } catch {
    return 0;
  }
  if (!/_test$/i.test(database)) return 0;
  return Math.min(Math.floor(raw), 30000);
}

export async function applyTestStepDelay(env = process.env) {
  const ms = testStepDelayMs(env);
  if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
  return ms;
}
