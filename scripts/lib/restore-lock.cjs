"use strict";
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const root = path.join(os.tmpdir(), "store-app-restore-locks");
function lockPath(database) {
  const safe = String(database).replace(/[^A-Za-z0-9_-]/g, "_");
  return path.join(root, `${safe}.json`);
}
function token() { return crypto.randomBytes(16).toString("hex"); }
module.exports = { root, lockPath, token };
