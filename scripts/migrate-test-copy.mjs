import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { config as loadEnv } from "dotenv";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";

loadEnv();
const mainUrl = new URL(process.env.DATABASE_URL ?? "");
if (!mainUrl.protocol.startsWith("mysql")) throw new Error("Expected a MySQL DATABASE_URL");
const mainDatabase = decodeURIComponent(mainUrl.pathname.slice(1));
const testDatabase = `${mainDatabase}_test`;
if (!testDatabase.endsWith("_test")) throw new Error("Refusing migration outside a _test database");
mainUrl.pathname = `/${testDatabase}`;
requireConfirmedDatabase(mainUrl.toString(), process.argv, ["_test"]);
const cli = resolve("node_modules", "prisma", "build", "index.js");
const action = process.argv[2] ?? "deploy";
const migration = "20261220100000_order_attribution_and_scale";
const args = action === "deploy"
  ? [cli, "migrate", "deploy"]
  : action === "resolve-rolled-back"
    ? [cli, "migrate", "resolve", "--rolled-back", migration]
    : (() => { throw new Error("Supported action: deploy | resolve-rolled-back"); })();
const result = spawnSync(process.execPath, args, {
  env: { ...process.env, DATABASE_URL: mainUrl.toString() },
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
