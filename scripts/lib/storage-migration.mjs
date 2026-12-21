import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { createStorageProvider } from "./storage-provider.mjs";

async function hashStream(stream) {
  const hash = createHash("sha256"); let size = 0;
  for await (const chunk of stream) { hash.update(chunk); size += chunk.length; }
  return { size, sha256: hash.digest("hex") };
}

export async function migrateStorageObjects({ source, destination, mapKey = key => key, onProgress = () => {} }) {
  const sourceProvider = typeof source.readStream === "function" ? source : createStorageProvider(source);
  const destinationProvider = typeof destination.writeFromStream === "function" ? destination : createStorageProvider(destination);
  const report = { copied: 0, skippedIdentical: 0, bytes: 0, objects: [] };
  try {
    let continuationToken;
    do {
      const page = await sourceProvider.list({ continuationToken });
      for (const item of page.objects) {
        const targetKey = mapKey(item.key);
        const digest = await hashStream(await sourceProvider.readStream(item.key));
        if (await destinationProvider.exists(targetKey)) {
          const current = await destinationProvider.verifyIntegrity(targetKey, digest);
          if (!current.valid) throw new Error(`Destination object conflicts with source: ${targetKey}`);
          report.skippedIdentical += 1;
          report.objects.push({ key: targetKey, size: digest.size, sha256: digest.sha256, action: "skipped-identical" });
          continue;
        }
        const staged = await spoolObject(sourceProvider, item.key);
        try {
          await destinationProvider.writeFromStream(targetKey, createReadStream(staged.path), digest);
          const verified = await destinationProvider.verifyIntegrity(targetKey, digest);
          if (!verified.valid) throw new Error(`Destination verification failed for ${targetKey} (expected ${digest.size}/${digest.sha256}, found ${verified.size}/${verified.sha256})`);
        } finally { const { rm } = await import("node:fs/promises"); await rm(staged.folder, { recursive: true, force: true }); }
        report.copied += 1; report.bytes += digest.size;
        report.objects.push({ key: targetKey, size: digest.size, sha256: digest.sha256, action: "copied" });
        onProgress({ copied: report.copied, bytes: report.bytes });
      }
      continuationToken = page.nextToken;
    } while (continuationToken);
    return report;
  } finally {
    if (sourceProvider !== source) await sourceProvider.close();
    if (destinationProvider !== destination) await destinationProvider.close();
  }
}

async function spoolObject(provider, key) {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { pipeline } = await import("node:stream/promises");
  const { createWriteStream } = await import("node:fs");
  const folder = await mkdtemp(join(tmpdir(), "storage-migration-"));
  const path = join(folder, "object");
  await pipeline(await provider.readStream(key), createWriteStream(path, { flags: "wx", mode: 0o600 }));
  return { path, folder };
}
