// Chunked-upload helpers (Stage 2): receipt bookkeeping and assembly of
// uploaded chunks into the final archive file. Pure filesystem/crypto —
// the HTTP layer owns sessions, auth and persistence of the bitmap.

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { rename, stat } from "node:fs/promises";
import { join } from "node:path";

export const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

export function chunkFileName(index) {
  return `chunk-${String(index).padStart(6, "0")}.bin`;
}

// Given the set/array of received chunk indexes, return the missing ones
// so an interrupted upload resumes exactly where it stopped.
export function missingChunks(received, chunkCount) {
  const have = new Set(received);
  const missing = [];
  for (let i = 0; i < chunkCount; i += 1) {
    if (!have.has(i)) missing.push(i);
  }
  return missing;
}

export function expectedChunkSize(index, chunkCount, totalSize, chunkBytes = UPLOAD_CHUNK_BYTES) {
  if (index < 0 || index >= chunkCount) throw new Error(`Chunk index ${index} out of range`);
  if (index < chunkCount - 1) return chunkBytes;
  return totalSize - chunkBytes * (chunkCount - 1);
}

// Assemble chunk files (in order) into outPath via a temp file + rename,
// verifying total size and whole-archive SHA-256 when supplied. Throws
// without leaving a partial outPath behind on mismatch.
export async function assembleUploadChunks({
  chunkDir,
  chunkCount,
  outPath,
  expectedSize = null,
  expectedSha256 = null,
}) {
  const tempPath = `${outPath}.assembling`;
  const hash = createHash("sha256");
  let total = 0;
  const output = createWriteStream(tempPath, { flags: "w", mode: 0o600 });
  try {
    for (let i = 0; i < chunkCount; i += 1) {
      const chunkPath = join(chunkDir, chunkFileName(i));
      const info = await stat(chunkPath).catch(() => null);
      if (!info) throw new Error(`Upload chunk ${i} is missing`);
      for await (const chunk of createReadStream(chunkPath)) {
        hash.update(chunk);
        total += chunk.length;
        if (!output.write(chunk)) {
          await new Promise((resolveDrain) => output.once("drain", resolveDrain));
        }
      }
    }
    await new Promise((resolveEnd, rejectEnd) => {
      output.once("error", rejectEnd);
      output.end(resolveEnd);
    });
  } catch (error) {
    output.destroy();
    throw error;
  }
  const sha256 = hash.digest("hex");
  if (expectedSize !== null && total !== expectedSize) {
    throw new Error(`Assembled archive size mismatch: expected ${expectedSize}, got ${total}`);
  }
  if (expectedSha256 && sha256 !== expectedSha256) {
    throw new Error("Assembled archive SHA-256 does not match the declared hash");
  }
  await rename(tempPath, outPath);
  return { size: total, sha256 };
}
