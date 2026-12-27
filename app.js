const { spawnSync } = require("node:child_process");
const result = spawnSync(
  process.execPath,
  ["scripts/guarded-prisma-migrate-deploy.mjs", "--confirm-db=u858169390_test_woocomme"],
  { stdio: "inherit" },
);
if (result.status !== 0) {
  console.error("Guarded migration failed; server not started.");
  process.exit(1);
}
require("./server.js");
