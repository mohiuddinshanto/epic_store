// Resolve a disposable _test database URL for test scripts.
// Order: EPIC_TEST_DATABASE_URL, then DATABASE_URL / .env* DATABASE_URL
// with only the database name replaced, then the XAMPP default
// (root, no password, 127.0.0.1). Refuses non-_test databases.
// Never prints credentials.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function databaseUrlFromEnvFiles() {
  for (const name of [".env", ".env.local", ".env.production", ".env.development"]) {
    const path = join(ROOT, name);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8").replace(/^﻿/, "");
    const match = text.match(/^\s*(?:export\s+)?DATABASE_URL\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s#]+))/m);
    const value = match?.[1] || match?.[2] || match?.[3];
    if (value) return value;
  }
  return null;
}

export function resolveTestDatabaseUrl(defaultDb = "epic_test") {
  let url;
  if (process.env.EPIC_TEST_DATABASE_URL) {
    url = new URL(process.env.EPIC_TEST_DATABASE_URL);
  } else {
    const base = process.env.DATABASE_URL || databaseUrlFromEnvFiles();
    if (base) {
      url = new URL(base);
      url.pathname = `/${process.env.EPIC_TEST_DB || defaultDb}`;
    } else {
      // XAMPP/MariaDB local default. Only used when nothing is configured;
      // the _test guard below still applies.
      url = new URL(`mysql://root@127.0.0.1:3306/${process.env.EPIC_TEST_DB || defaultDb}`);
    }
  }
  const databaseName = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!databaseName.endsWith("_test")) {
    throw new Error(`REFUSING: database "${databaseName}" does not end in _test. Tests only run against disposable _test databases.`);
  }
  return { url: url.toString(), databaseName };
}
