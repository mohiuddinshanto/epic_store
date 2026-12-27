import { link, rm } from "node:fs/promises";

/**
 * Verify a completed temporary archive and publish it atomically without ever
 * replacing an existing destination. A same-directory hard link gives the
 * final name atomically and fails with EEXIST on collisions; removing the
 * partial name then completes publication.
 */
export async function verifyAndPublishBackup({ partialPath, finalPath, verify, beforePublish }) {
  let published = false;
  try {
    const result = await verify(partialPath);
    if (result?.status !== "VERIFIED") throw new Error("Archive verification did not return VERIFIED");
    if (beforePublish) await beforePublish();
    await link(partialPath, finalPath);
    published = true;
    await rm(partialPath);
    return result;
  } catch (error) {
    if (!published) await rm(partialPath, { force: true });
    throw error;
  }
}
