import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { config as loadEnv } from "dotenv";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";

loadEnv();
const url = new URL(process.env.DATABASE_URL ?? "");
if (!url.protocol.startsWith("mysql")) throw new Error("Expected MySQL DATABASE_URL");
const mainName = decodeURIComponent(url.pathname.slice(1));
const requested = process.argv.find((arg) => arg.startsWith("--database="))?.slice("--database=".length);
const testName = requested || `${mainName}_test`;
if (!/_(test|bench)$/.test(testName) || !/^[A-Za-z0-9_]+$/.test(testName)) throw new Error("Refusing benchmark without an explicitly safe _test or _bench database name");
url.pathname = `/${testName}`;
requireConfirmedDatabase(url.toString(), process.argv, ["_test", "_bench"]);
const tsx = resolve("node_modules", "tsx", "dist", "cli.mjs");
const script = resolve("scripts", "benchmark-order-scale.ts");
const result = spawnSync(process.execPath, [tsx, script, ...process.argv.slice(2)], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
