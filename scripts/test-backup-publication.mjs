import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyAndPublishBackup } from "./lib/backup-publication.mjs";

const root = await mkdtemp(join(tmpdir(), "backup-publication-test-"));
const exists = async path => (await readdir(root)).includes(path.slice(root.length + 1));
try {
  const failedPartial = join(root, "verify-failed.partial");
  const failedFinal = join(root, "verify-failed.zip");
  await writeFile(failedPartial, "unverified bytes", { flag: "wx" });
  await assert.rejects(verifyAndPublishBackup({
    partialPath: failedPartial,
    finalPath: failedFinal,
    verify: async () => { throw new Error("injected verification failure"); },
  }), /injected verification failure/);
  assert.equal(await exists(failedPartial), false, "verification failure must remove only the new partial");
  assert.equal(await exists(failedFinal), false, "verification failure must not publish a final archive");

  const interruptedPartial = join(root, "interrupted.partial");
  const interruptedFinal = join(root, "interrupted.zip");
  await writeFile(interruptedPartial, "verified but not published", { flag: "wx" });
  await assert.rejects(verifyAndPublishBackup({
    partialPath: interruptedPartial,
    finalPath: interruptedFinal,
    verify: async () => ({ status: "VERIFIED" }),
    beforePublish: async () => { throw new Error("injected interruption before publication"); },
  }), /injected interruption/);
  assert.equal(await exists(interruptedPartial), false, "interruption before publication must clean the partial");
  assert.equal(await exists(interruptedFinal), false, "interruption before publication must leave no final name");

  const successPartial = join(root, "success.partial");
  const successFinal = join(root, "success.zip");
  await writeFile(successPartial, "verified archive", { flag: "wx" });
  const verification = await verifyAndPublishBackup({
    partialPath: successPartial,
    finalPath: successFinal,
    verify: async path => {
      assert.equal(path, successPartial, "verification must run against the partial path");
      return { status: "VERIFIED", archiveEntries: 4 };
    },
  });
  assert.equal(verification.status, "VERIFIED");
  assert.equal(await readFile(successFinal, "utf8"), "verified archive");
  assert.equal(await exists(successPartial), false, "successful publication must remove the partial name");

  const collisionPartial = join(root, "collision.partial");
  const collisionFinal = join(root, "collision.zip");
  await writeFile(collisionPartial, "new archive", { flag: "wx" });
  await writeFile(collisionFinal, "existing legitimate archive", { flag: "wx" });
  await assert.rejects(verifyAndPublishBackup({
    partialPath: collisionPartial,
    finalPath: collisionFinal,
    verify: async () => ({ status: "VERIFIED" }),
  }), { code: "EEXIST" });
  assert.equal(await readFile(collisionFinal, "utf8"), "existing legitimate archive", "collision must preserve the existing archive byte-for-byte");
  assert.equal(await exists(collisionPartial), false, "collision must clean the new partial artifact");

  console.log(JSON.stringify({
    status: "PASS",
    verificationFailureBeforePublication: "PASS",
    interruptionBeforePublication: "PASS",
    successfulVerificationAndPublication: "PASS",
    existingFinalCollisionPreserved: "PASS",
    partialCleanup: "PASS",
  }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
