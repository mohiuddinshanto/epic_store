import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join, resolve, sep } from "node:path";
import { prisma } from "./prisma.js";
import { decrypt } from "./crypto.js";
import sharp from "sharp";

export type StorageConfig =
  | { provider: "local"; folderPath: string; publicBaseUrl: string }
  | { provider: "hostinger-object-storage"; endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string; publicBaseUrl?: string; prefix?: string; pathStyle?: boolean };

const has = (value: unknown, key: string): boolean => Boolean(value && typeof value === "object" && key in (value as Record<string, unknown>));

// Local fallback must use UPLOADS_DIR outside the deployment.
// Never default to a folder inside the app (it is wiped on redeploy).
export function safeUploadsRoot(): string {
  // Local development: use ./uploads so the image library works without Hostinger paths.
  if (process.env.NODE_ENV !== "production") return resolve(process.cwd(), "uploads");
  const dir = process.env.UPLOADS_DIR;
  if (!dir || !isAbsolute(dir)) throw new Error("Storage is not configured and UPLOADS_DIR is not set to an absolute path outside the deployment. Set UPLOADS_DIR or configure storage, then retry.");
  const root = resolve(dir);
  const cwd = resolve(process.cwd());
  if (root === cwd || root.startsWith(`${cwd}${sep}`) || !isPersistentLocalStoragePath(root)) throw new Error("UPLOADS_DIR points inside the deployment (hbuilds/public_html/app folder) and would be lost on redeploy. Move it outside the deployment, then retry.");
  return root;
}
const IMAGE_CONTENT_TYPES: Record<string, string> = {
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

function s3ProductPrefix(config: Extract<StorageConfig, { provider: "hostinger-object-storage" }>): string {
  const prefix = (config.prefix ?? "uploads/products").replace(/^\/+|\/+$/g, "");
  if (!prefix || prefix.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))) throw new Error("Invalid S3 storage prefix");
  return prefix;
}

function publicS3ImageUrl(config: Extract<StorageConfig, { provider: "hostinger-object-storage" }>, filename: string, key: string): string {
  if (config.publicBaseUrl) return `${config.publicBaseUrl.replace(/[\\/]+$/, "")}/${encodeURIComponent(filename)}`;
  return `${config.endpoint.replace(/[\\/]+$/, "")}/${config.bucket}/${key}`;
}

export function imageContentType(filename: string): string | undefined {
  return IMAGE_CONTENT_TYPES[extname(filename).toLowerCase()];
}

export function isPersistentLocalStoragePath(value: string): boolean {
  if (!isAbsolute(value)) return false;
  const segments = value.replace(/\\/g, "/").toLowerCase().split("/").filter(Boolean);
  return !segments.includes("hbuilds") && !segments.includes("public_html");
}

export async function getLocalProductsDirectory(): Promise<string> {
  const state = await loadStorageConfigState();
  if (state.status === "undecryptable" || state.status === "invalid") throw new Error("Storage configuration exists but cannot be decrypted/read (wrong APP_ENCRYPTION_KEY after restore?). Refusing to switch storage silently. Restore the original key or reconfigure storage.");
  return state.config?.provider === "local" ? resolve(state.config.folderPath) : join(safeUploadsRoot(), "products");
}

export async function readProductImage(filename: string): Promise<{ buffer: Buffer; contentType: string } | null> {
  const safeName = basename(filename);
  const contentType = imageContentType(safeName);
  if (!contentType || safeName !== filename || safeName.startsWith(".")) return null;

  const roots = [await getLocalProductsDirectory()];
  try { roots.push(join(safeUploadsRoot(), "products")); } catch { /* no safe local fallback */ }
  for (const rootValue of [...new Set(roots)]) {
    const root = resolve(rootValue);
    const filePath = resolve(root, safeName);
    if (!filePath.startsWith(`${root}${sep}`)) continue;
    try {
      const buffer = await import("node:fs/promises").then(({ readFile }) => readFile(filePath));
      return { buffer, contentType };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return null;
}

export function isLocalConfig(value: unknown): value is Extract<StorageConfig, { provider: "local" }> {
  return has(value, "provider") && (value as { provider: string }).provider === "local" && typeof (value as Extract<StorageConfig, { provider: "local" }>).folderPath === "string" && typeof (value as Extract<StorageConfig, { provider: "local" }>).publicBaseUrl === "string";
}

export function isHostingerConfig(value: unknown): value is Extract<StorageConfig, { provider: "hostinger-object-storage" }> {
  return has(value, "provider") && (value as { provider: string }).provider === "hostinger-object-storage" && ["endpoint", "bucket", "accessKeyId", "secretAccessKey"].every(key => typeof (value as Record<string, unknown>)[key] === "string");
}

export type StorageConfigState =
  | { status: "ok"; config: StorageConfig }
  | { status: "missing"; config: null }
  | { status: "undecryptable" | "invalid"; config: null };

export async function loadStorageConfigState(): Promise<StorageConfigState> {
  const config = await prisma.storeConfig.findUnique({ where: { id: "store-config-singleton" }, select: { storageConfig: true } });
  const stored = config?.storageConfig as { encrypted?: string } | null;
  if (!stored?.encrypted) return { status: "missing", config: null };
  let parsed: unknown;
  try { parsed = decrypt<unknown>(stored.encrypted); }
  catch { return { status: "undecryptable", config: null }; }
  if (isLocalConfig(parsed) || isHostingerConfig(parsed)) return { status: "ok", config: parsed };
  return { status: "invalid", config: null };
}

export async function loadStorageConfig(): Promise<StorageConfig | null> {
  return (await loadStorageConfigState()).config;
}

export async function uploadImage(file: { buffer: Buffer; mimetype: string; originalname: string }, hero = false): Promise<string> {
  const storageConfig = await loadStorageConfig();
  if (!storageConfig) throw new Error("Storage is not configured. Add it from the Storage settings, then retry.");

  const originalExt = (extname(file.originalname) || ".img").toLowerCase();
  const optimized = [".gif", ".svg"].includes(originalExt)
    ? file.buffer
    : await sharp(file.buffer).rotate().resize({ width: hero ? 1600 : 1000, withoutEnlargement: true }).webp({ quality: hero ? 70 : 78 }).toBuffer();
  const ext = optimized === file.buffer ? originalExt : ".webp";

  if (storageConfig.provider === "local") {
    const productsDir = resolve(storageConfig.folderPath);
    mkdirSync(productsDir, { recursive: true, mode: 0o755 });
    const hash = createHash("sha256").update(optimized).digest("hex");
    const existing = readdirSync(productsDir).find((name) => name.startsWith(hash));
    const baseUrl = storageConfig.publicBaseUrl.replace(/\/+$/, "");
    if (existing) return `${baseUrl}/${existing}`;
    const filename = `${hash}${ext}`;
    writeFileSync(join(productsDir, filename), optimized, { mode: 0o644 });
    return `${baseUrl}/${filename}`;
  }

  const { PutObjectCommand, S3Client } = await import("@aws-sdk/client-s3");
  const hash = createHash("sha256").update(optimized).digest("hex").slice(0, 12);
  const filename = `${hash}${ext}`;
  const key = `${s3ProductPrefix(storageConfig)}/${filename}`;
  const client = new S3Client({ region: storageConfig.region, endpoint: storageConfig.endpoint, forcePathStyle: storageConfig.pathStyle !== false, credentials: { accessKeyId: storageConfig.accessKeyId, secretAccessKey: storageConfig.secretAccessKey } });
  await client.send(new PutObjectCommand({ Bucket: storageConfig.bucket, Key: key, Body: optimized, ContentType: ext === ".webp" ? "image/webp" : file.mimetype, ACL: "public-read" }));
  return publicS3ImageUrl(storageConfig, filename, key);
}

export async function listImages(): Promise<Array<{ url: string; filename: string; size: number; modifiedAt: Date }>> {
  const state = await loadStorageConfigState();
  // A config that exists but cannot be decrypted may be an S3 store:
  // never silently switch it to local storage.
  if (state.status === "undecryptable" || state.status === "invalid") throw new Error("Storage configuration exists but cannot be decrypted/read (wrong APP_ENCRYPTION_KEY after restore?). Refusing to switch storage silently. Restore the original key or reconfigure storage.");
  const config = state.config;
  // Fresh installs / restored stores may have no storage config yet:
  // list from UPLOADS_DIR/products (outside the deployment) only.
  if (!config || config.provider === "local") {
    const directory = config ? resolve(config.folderPath) : join(safeUploadsRoot(), "products");
    mkdirSync(directory, { recursive: true });
    const base = config ? config.publicBaseUrl.replace(/\/+$/, "") : "/uploads/products";
    return readdirSync(directory).flatMap((filename) => {
      try {
        const info = statSync(join(directory, filename));
        if (!info.isFile() || !/^\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i.test(extname(filename))) return [];
        return [{ url: `${base}/${encodeURIComponent(filename)}`, filename, size: info.size, modifiedAt: info.mtime }];
      } catch { return []; }
    }).sort((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime());
  }
  const { ListObjectsV2Command, S3Client } = await import("@aws-sdk/client-s3");
  const client = new S3Client({ region: config.region, endpoint: config.endpoint, forcePathStyle: config.pathStyle !== false, credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey } });
  const contents = [] as Array<{ Key?: string; Size?: number; LastModified?: Date }>;
  let continuationToken: string | undefined;
  do {
    const objects = await client.send(new ListObjectsV2Command({ Bucket: config.bucket, Prefix: `${s3ProductPrefix(config)}/`, ContinuationToken: continuationToken }));
    contents.push(...(objects.Contents ?? []));
    continuationToken = objects.IsTruncated ? objects.NextContinuationToken : undefined;
  } while (continuationToken);
  const prefix = `${s3ProductPrefix(config)}/`;
  return contents.flatMap((object) => {
    const filename = object.Key?.startsWith(prefix) ? object.Key.slice(prefix.length) : undefined;
    if (!filename || filename.includes("/")) return [];
    return [{ url: publicS3ImageUrl(config, filename, `${prefix}${filename}`), filename, size: object.Size ?? 0, modifiedAt: object.LastModified ?? new Date(0) }];
  }).sort((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime());
}

export async function deleteImage(url: string): Promise<void> {
  const storageConfig = await loadStorageConfig();
  if (!storageConfig) return;
  let parsed: URL;
  try { parsed = new URL(url, storageConfig.provider === "local" ? storageConfig.publicBaseUrl : storageConfig.publicBaseUrl ?? storageConfig.endpoint); }
  catch { throw new Error("Invalid media URL"); }
  const baseUrl = storageConfig.provider === "local"
    ? new URL(storageConfig.publicBaseUrl)
    : new URL(storageConfig.publicBaseUrl ?? `${storageConfig.endpoint.replace(/\/+$/, "")}/${storageConfig.bucket}/${s3ProductPrefix(storageConfig)}`);
  const basePath = baseUrl.pathname.replace(/\/+$/, "");
  if (parsed.host !== baseUrl.host || !parsed.pathname.startsWith(`${basePath}/`)) throw new Error("Image is outside the configured storage folder");
  const filename = decodeURIComponent(parsed.pathname.slice(basePath.length + 1));
  const expectedName = storageConfig.provider === "local" ? filename : filename.replace(new RegExp(`^${s3ProductPrefix(storageConfig).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`), "");
  if (!expectedName || expectedName.includes("/") || expectedName.includes("\\") || expectedName === "." || expectedName === "..") throw new Error("Invalid image path");
  if (storageConfig.provider === "local") {
    const root = resolve(storageConfig.folderPath);
    const file = resolve(root, expectedName);
    if (!file.startsWith(`${root}${process.platform === "win32" ? "\\" : "/"}`)) throw new Error("Invalid image path");
    try {
      unlinkSync(file);
    } catch {
      // file already gone or not deletable — treat as success
    }
    return;
  }
  const { DeleteObjectCommand, S3Client } = await import("@aws-sdk/client-s3");
  const client = new S3Client({ region: storageConfig.region, endpoint: storageConfig.endpoint, forcePathStyle: storageConfig.pathStyle !== false, credentials: { accessKeyId: storageConfig.accessKeyId, secretAccessKey: storageConfig.secretAccessKey } });
  await client.send(new DeleteObjectCommand({ Bucket: storageConfig.bucket, Key: `${s3ProductPrefix(storageConfig)}/${expectedName}` }));
}
