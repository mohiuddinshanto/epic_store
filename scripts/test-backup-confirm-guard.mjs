// The backup panel must not use native window.confirm: browsers can
// suppress it ("prevent additional dialogs"), silently returning true
// and deleting/unlocking/restoring without operator confirmation.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const panel = await readFile(new URL("../components/backup-panel.tsx", import.meta.url), "utf8");
const codeOnly = panel.replace(/\/\/.*$/gm, "");
assert.ok(!codeOnly.includes("window.confirm"), "backup-panel.tsx still uses window.confirm");
assert.ok(panel.includes("askConfirm"), "in-page askConfirm missing");
assert.ok(panel.includes('role="dialog"'), "confirm dialog markup missing");
console.log("PASS backup panel confirmation cannot be suppressed by the browser");
