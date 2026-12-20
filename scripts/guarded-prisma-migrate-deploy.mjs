import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { config } from "dotenv";
import { requireConfirmedDatabase } from "./lib/db-confirmation.mjs";

config();
const { url } = requireConfirmedDatabase(process.env.DATABASE_URL, process.argv);
const cli = resolve("node_modules", "prisma", "build", "index.js");
const result = spawnSync(process.execPath, [cli, "migrate", "deploy"], {
  env: { ...process.env, DATABASE_URL: url.toString() },
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
