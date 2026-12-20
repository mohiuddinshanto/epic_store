import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { config } from "dotenv";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";

config();
const url = new URL(process.env.DATABASE_URL ?? "");
if (!url.protocol.startsWith("mysql")) throw new Error("Expected a MySQL DATABASE_URL");
const mainDb = decodeURIComponent(url.pathname.slice(1));
const database = process.argv.find((arg) => arg.startsWith("--database="))?.slice("--database=".length) ?? `${mainDb}_bench`;
if (!/^[A-Za-z0-9_]+$/.test(database) || !database.endsWith("_bench")) throw new Error("Order creation benchmark only permits a _bench database");
url.pathname = `/${database}`;
requireConfirmedDatabase(url.toString(), process.argv, ["_bench"]);
const tsx = resolve("node_modules", "tsx", "dist", "cli.mjs");
const script = resolve("scripts", "benchmark-order-create.ts");
const result = spawnSync(process.execPath, [tsx, script, ...process.argv.slice(2)], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
