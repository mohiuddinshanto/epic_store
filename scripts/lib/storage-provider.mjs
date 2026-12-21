import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  DeleteObjectCommand,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { NodeHttpHandler } from "@smithy/node-http-handler";

const PAGE_SIZE = 1000;
const MULTIPART_PART_SIZE = 8 * 1024 * 1024;
const SAFE_KEY = (key) => typeof key === "string" && key.length > 0 && !key.includes("\0") && !key.includes("\\") && !key.split("/").some(part => part === ".." || part === "." || part === "");

async function digestStream(stream) {
  const hash = createHash("sha256"); let size = 0;
  for await (const chunk of stream) { hash.update(chunk); size += chunk.length; }
  return { size, sha256: hash.digest("hex") };
}

export class LocalStorageProvider {
  constructor(rootPath) {
    if (typeof rootPath !== "string" || !isAbsolute(rootPath)) throw new Error("Local storage root must be an absolute path");
    this.root = resolve(rootPath);
    this.kind = "local";
  }
  pathFor(key) {
    if (!SAFE_KEY(key)) throw new Error("Invalid local storage key");
    const candidate = resolve(this.root, ...key.split("/"));
    if (!candidate.startsWith(`${this.root}${sep}`)) throw new Error("Local storage key escapes the configured root");
    return candidate;
  }
  async *walk(directory, prefix = "") {
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    for (const entry of entries) {
      const key = prefix ? `${prefix}/${entry.name}` : entry.name;
      const path = join(directory, entry.name);
      const info = await lstat(path);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) yield* this.walk(path, key);
      else if (info.isFile()) yield { key, size: info.size, lastModified: info.mtime };
    }
  }
  async list({ prefix = "", continuationToken } = {}) {
    const all = [];
    for await (const item of this.walk(this.root)) if (!prefix || item.key.startsWith(prefix)) all.push(item);
    all.sort((a, b) => a.key.localeCompare(b.key));
    const offset = continuationToken ? Number(continuationToken) : 0;
    const objects = all.slice(offset, offset + PAGE_SIZE);
    const next = offset + objects.length < all.length ? String(offset + objects.length) : undefined;
    return { objects, nextToken: next };
  }
  readStream(key) { return createReadStream(this.pathFor(key)); }
  async writeFromStream(key, source, { size, sha256, overwrite = false } = {}) {
    const path = this.pathFor(key); await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const flags = overwrite ? "w" : "wx";
    const hash = createHash("sha256"); let written = 0;
    const meter = new Transform({ transform(chunk, _encoding, callback) { hash.update(chunk); written += chunk.length; callback(null, chunk); } });
    try { await pipeline(source, meter, createWriteStream(path, { flags, mode: 0o600 })); }
    catch (error) { throw error; }
    const actualHash = hash.digest("hex");
    if (size !== undefined && size !== written) throw new Error(`Local write size mismatch for ${key}`);
    if (sha256 && sha256 !== actualHash) throw new Error(`Local write checksum mismatch for ${key}`);
    return { size: written, sha256: actualHash };
  }
  async exists(key) { try { return (await stat(this.pathFor(key))).isFile(); } catch (error) { if (error.code === "ENOENT") return false; throw error; } }
  async delete(key) { await rm(this.pathFor(key), { force: true }); }
  async metadata(key) { const info = await stat(this.pathFor(key)); return { size: info.size, lastModified: info.mtime }; }
  async verifyIntegrity(key, expected = {}) {
    const result = await digestStream(this.readStream(key));
    if (expected.size !== undefined && result.size !== expected.size) return { valid: false, ...result };
    if (expected.sha256 && result.sha256 !== expected.sha256) return { valid: false, ...result };
    return { valid: true, ...result };
  }
  async close() {}
}

function transient(error) {
  for (let current = error, depth = 0; current && depth < 5; current = current.cause, depth += 1) {
    const status = current?.$metadata?.httpStatusCode ?? current?.statusCode ?? current?.$response?.statusCode;
    if ([408, 429, 500, 502, 503, 504].includes(status) || ["TimeoutError", "NetworkingError", "ECONNRESET", "ETIMEDOUT", "EPIPE", "ECONNREFUSED", "RequestTimeout"].includes(current?.name) || ["ECONNRESET", "ETIMEDOUT", "EPIPE"].includes(current?.code)) return true;
  }
  return false;
}

export class S3StorageProvider {
  constructor(config, { maxRetries = 3, retryBaseMs = 30, partSize = MULTIPART_PART_SIZE, requestTimeoutMs = 0 } = {}) {
    const accessKeyId = config?.accessKeyId ?? config?.credentials?.accessKeyId;
    const secretAccessKey = config?.secretAccessKey ?? config?.credentials?.secretAccessKey;
    if (!accessKeyId || !secretAccessKey) throw new Error("S3 credentials are required in the storage configuration or S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY environment variables");
    if (!config.endpoint || !config.bucket) throw new Error("S3 endpoint and bucket are required");
    this.endpoint = new URL(config.endpoint);
    if (!/^https?:$/.test(this.endpoint.protocol)) throw new Error("S3 endpoint must use HTTP or HTTPS");
    if (this.endpoint.username || this.endpoint.password || this.endpoint.search || this.endpoint.hash) throw new Error("S3 endpoint cannot contain credentials, a query, or a fragment");
    if (typeof config.bucket !== "string" || !config.bucket || /[\\/\0]/.test(config.bucket)) throw new Error("S3 bucket name is invalid");
    this.bucket = config.bucket;
    this.prefix = String(config.prefix || "").replace(/^\/+|\/+$/g, "");
    if (this.prefix && !SAFE_KEY(this.prefix)) throw new Error("S3 prefix is invalid");
    this.maxRetries = maxRetries;
    this.retryBaseMs = retryBaseMs;
    this.partSize = Math.max(5 * 1024 * 1024, partSize);
    this.kind = "s3";
    this.client = new S3Client({ region: config.region || "us-east-1", endpoint: this.endpoint.toString(), forcePathStyle: config.pathStyle !== false, maxAttempts: 1, requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED", credentials: { accessKeyId, secretAccessKey }, ...(requestTimeoutMs > 0 ? { requestHandler: new NodeHttpHandler({ requestTimeout: requestTimeoutMs, throwOnRequestTimeout: true }) } : {}) });
  }
  async send(command) {
    let lastError;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try { return await this.client.send(typeof command === "function" ? command() : command); }
      catch (error) {
        lastError = error;
        if (!transient(error) || attempt === this.maxRetries) throw error;
        await new Promise(resolvePromise => setTimeout(resolvePromise, this.retryBaseMs * 2 ** attempt));
      }
    }
    throw lastError;
  }
  objectKey(key) {
    if (!SAFE_KEY(key)) throw new Error("Invalid S3 object key");
    return this.prefix ? `${this.prefix}/${key}` : key;
  }
  relativeKey(key) {
    if (!this.prefix) return key;
    const root = `${this.prefix}/`;
    if (!key.startsWith(root)) throw new Error("S3 object is outside the configured application prefix");
    const relative = key.slice(root.length);
    if (!SAFE_KEY(relative)) throw new Error("S3 object key is unsafe");
    return relative;
  }
  async list({ prefix = "", continuationToken } = {}) {
    const cleanPrefix = String(prefix || "").replace(/^\/+|\/+$/g, "");
    const queryPrefix = cleanPrefix ? this.objectKey(cleanPrefix) : this.prefix;
    const actualPrefix = queryPrefix ? `${queryPrefix}/` : "";
    const result = await this.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: actualPrefix, ContinuationToken: continuationToken, MaxKeys: PAGE_SIZE }));
    return {
      objects: (result.Contents || []).filter(item => item.Key && item.Key !== actualPrefix).map(item => ({ key: this.relativeKey(item.Key), size: item.Size ?? 0, lastModified: item.LastModified ?? new Date(0) })),
      nextToken: result.IsTruncated ? result.NextContinuationToken : undefined,
    };
  }
  async readStream(key) {
    const result = await this.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key) }));
    if (!result.Body) throw new Error(`S3 returned no body for ${key}`);
    return result.Body;
  }
  async putStream(key, source, size, expectedSha256) {
    const objectKey = this.objectKey(key);
    const hash = createHash("sha256"); let bytes = 0;
    const meter = new Transform({ transform(chunk, _encoding, callback) { hash.update(chunk); bytes += chunk.length; callback(null, chunk); } });
    const spool = await mkdtemp(join(tmpdir(), "s3-upload-stream-"));
    const spoolPath = join(spool, "payload");
    try {
      await pipeline(source, meter, createWriteStream(spoolPath, { flags: "wx", mode: 0o600 }));
      const sha256 = hash.digest("hex");
      if (size !== undefined && bytes !== size) throw new Error(`S3 stream size mismatch for ${key}`);
      if (expectedSha256 && expectedSha256 !== sha256) throw new Error(`S3 stream checksum mismatch for ${key}`);
      await this.send(() => new PutObjectCommand({ Bucket: this.bucket, Key: objectKey, Body: createReadStream(spoolPath), ContentLength: bytes }));
      return { size: bytes, sha256 };
    } finally { await rm(spool, { recursive: true, force: true }); }
  }
  async multipart(key, source) {
    const objectKey = this.objectKey(key);
    const { UploadId } = await this.send(new CreateMultipartUploadCommand({ Bucket: this.bucket, Key: objectKey }));
    if (!UploadId) throw new Error("S3 did not return a multipart upload identifier");
    const parts = []; const hash = createHash("sha256"); let size = 0; let partNumber = 1; let buffered = Buffer.alloc(0);
    const uploadPart = async body => {
      const result = await this.send(new UploadPartCommand({ Bucket: this.bucket, Key: objectKey, UploadId, PartNumber: partNumber, Body: body, ContentLength: body.length }));
      parts.push({ PartNumber: partNumber, ETag: result.ETag }); partNumber += 1;
    };
    try {
      for await (const chunkValue of source) {
        const chunk = Buffer.isBuffer(chunkValue) ? chunkValue : Buffer.from(chunkValue);
        hash.update(chunk); size += chunk.length;
        let offset = 0;
        while (offset < chunk.length) {
          const needed = this.partSize - buffered.length;
          const take = Math.min(needed, chunk.length - offset);
          buffered = buffered.length ? Buffer.concat([buffered, chunk.subarray(offset, offset + take)], buffered.length + take) : chunk.subarray(offset, offset + take);
          offset += take;
          if (buffered.length === this.partSize) { await uploadPart(buffered); buffered = Buffer.alloc(0); }
        }
      }
      if (buffered.length || !parts.length) await uploadPart(buffered);
      await this.send(new CompleteMultipartUploadCommand({ Bucket: this.bucket, Key: objectKey, UploadId, MultipartUpload: { Parts: parts } }));
      return { size, sha256: hash.digest("hex") };
    } catch (error) {
      await this.send(new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: objectKey, UploadId })).catch(() => {});
      throw error;
    }
  }
  async writeFromStream(key, source, { size } = {}) {
    if (size !== undefined && size < this.partSize) return this.putStream(key, source, size);
    return this.multipart(key, source);
  }
  async exists(key) {
    try { await this.send(new HeadObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key) })); return true; }
    catch (error) { if (["NotFound", "NoSuchKey", "NotFoundException"].includes(error?.name) || error?.$metadata?.httpStatusCode === 404) return false; throw error; }
  }
  async delete(key) { await this.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key) })); }
  async metadata(key) {
    const result = await this.send(new HeadObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key) }));
    return { size: result.ContentLength ?? 0, lastModified: result.LastModified ?? new Date(0), sha256: result.Metadata?.sha256 };
  }
  async verifyIntegrity(key, expected = {}) {
    const result = await digestStream(await this.readStream(key));
    if (expected.size !== undefined && result.size !== expected.size) return { valid: false, ...result };
    if (expected.sha256 && result.sha256 !== expected.sha256) return { valid: false, ...result };
    return { valid: true, ...result };
  }
  async close() { this.client.destroy(); }
}

export function createStorageProvider(config, options) {
  if (config?.provider === "local") return new LocalStorageProvider(config.folderPath || config.rootPath);
  if (["s3", "hostinger-object-storage"].includes(config?.provider)) return new S3StorageProvider(config, options);
  throw new Error("Unsupported storage provider");
}

export function configuredS3CredentialsFromEnvironment(env = process.env) {
  const accessKeyId = env.S3_ACCESS_KEY_ID;
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) throw new Error("Set S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY in the environment");
  return { accessKeyId, secretAccessKey };
}

export function streamToHash() { return digestStream; }
