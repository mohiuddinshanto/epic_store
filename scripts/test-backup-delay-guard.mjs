// Guard checks for the test-only step delay: off by default, and
// impossible to enable against a non-_test (production) database.
import assert from "node:assert/strict";
import { testStepDelayMs } from "./lib/test-step-delay.mjs";

const testDb = "mysql://root@127.0.0.1:3307/epic_test";
const prodDb = "mysql://user:pass@host:3306/store_db";

assert.equal(testStepDelayMs({ DATABASE_URL: testDb }), 0, "off by default");
assert.equal(testStepDelayMs({ DATABASE_URL: testDb, EPIC_TEST_STEP_DELAY_MS: "0" }), 0);
assert.equal(testStepDelayMs({ DATABASE_URL: testDb, EPIC_TEST_STEP_DELAY_MS: "abc" }), 0);
assert.equal(testStepDelayMs({ DATABASE_URL: testDb, EPIC_TEST_STEP_DELAY_MS: "5000" }), 5000);
assert.equal(testStepDelayMs({ DATABASE_URL: testDb, EPIC_TEST_STEP_DELAY_MS: "999999" }), 30000, "capped at 30s");
assert.equal(testStepDelayMs({ DATABASE_URL: prodDb, EPIC_TEST_STEP_DELAY_MS: "5000" }), 0, "production database refused");
assert.equal(testStepDelayMs({ EPIC_TEST_STEP_DELAY_MS: "5000" }), 0, "missing DATABASE_URL refused");
assert.equal(testStepDelayMs({ DATABASE_URL: "not a url", EPIC_TEST_STEP_DELAY_MS: "5000" }), 0);

console.log("PASS test step delay guard: off by default, _test databases only, capped at 30s");
