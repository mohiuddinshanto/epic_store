import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { open, rm, stat } from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

// Streaming passphrase-based archive encryption:
// Format: [8 bytes MAGIC "ESTENC01"][16 bytes salt][12 bytes iv][ciphertext...][16 bytes authTag]
// KDF: scrypt (N=16384, r=8, p=1, dkLen=32)
// Passphrases are never stored, persisted, or included in errors/logs.

export const ENCRYPTED_MAGIC = Buffer.from("ESTENC01", "ascii");
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = ENCRYPTED_MAGIC.length + SALT_LEN + IV_LEN;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function deriveKey(passphrase, salt) {
  if (typeof passphrase !== "string" || passphrase.length < 8) {
    throw new Error("Archive encryption passphrase must be at least 8 characters");
  }
  return new Promise((resolveKey, rejectKey) => {
    scrypt(Buffer.from(passphrase, "utf8"), salt, 32, SCRYPT_PARAMS, (err, derived) => {
      if (err) rejectKey(err);
      else resolveKey(derived);
    });
  });
}

export async function isEncryptedArchiveFile(filePath) {
  const handle = await open(filePath, "r");
  try {
    const header = Buffer.alloc(ENCRYPTED_MAGIC.length);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return bytesRead === ENCRYPTED_MAGIC.length && header.equals(ENCRYPTED_MAGIC);
  } finally {
    await handle.close();
  }
}

export async function encryptArchiveFile(inputPath, outputPath, passphrase) {
  const salt = randomBytes(SALT_LEN);
  const iv = randomBytes(IV_LEN);
  const key = await deriveKey(passphrase, salt);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const output = createWriteStream(outputPath, { flags: "wx", mode: 0o600 });

  let writtenHeader = false;
  let bytesOut = 0;
  try {
    await new Promise((resolveWrite, rejectWrite) => {
      output.once("error", rejectWrite);
      output.write(Buffer.concat([ENCRYPTED_MAGIC, salt, iv]), err => (err ? rejectWrite(err) : resolveWrite()));
    });
    writtenHeader = true;
    bytesOut += HEADER_LEN;

    const meter = new Transform({
      transform(chunk, _enc, cb) {
        bytesOut += chunk.length;
        cb(null, chunk);
      },
    });
    await pipeline(createReadStream(inputPath), cipher, meter, output, { end: false });
    const tag = cipher.getAuthTag();
    bytesOut += tag.length;
    await new Promise((resolveEnd, rejectEnd) => {
      output.once("error", rejectEnd);
      output.end(tag, err => (err ? rejectEnd(err) : resolveEnd()));
    });
    key.fill(0);
    return { encrypted: true, bytes: bytesOut, algorithm: "AES-256-GCM", kdf: "scrypt" };
  } catch (error) {
    key.fill(0);
    output.destroy();
    if (writtenHeader) await rm(outputPath, { force: true }).catch(() => {});
    throw error;
  }
}

export async function decryptArchiveFile(inputPath, outputPath, passphrase) {
  const info = await stat(inputPath);
  if (info.size < HEADER_LEN + TAG_LEN) {
    throw new Error("Encrypted archive is truncated or corrupt");
  }
  const handle = await open(inputPath, "r");
  let salt;
  let iv;
  let tag;
  try {
    const header = Buffer.alloc(HEADER_LEN);
    const { bytesRead } = await handle.read(header, 0, HEADER_LEN, 0);
    if (bytesRead !== HEADER_LEN || !header.subarray(0, ENCRYPTED_MAGIC.length).equals(ENCRYPTED_MAGIC)) {
      throw new Error("File is not a recognized encrypted backup archive");
    }
    salt = header.subarray(ENCRYPTED_MAGIC.length, ENCRYPTED_MAGIC.length + SALT_LEN);
    iv = header.subarray(ENCRYPTED_MAGIC.length + SALT_LEN, HEADER_LEN);
    tag = Buffer.alloc(TAG_LEN);
    const tagRead = await handle.read(tag, 0, TAG_LEN, info.size - TAG_LEN);
    if (tagRead.bytesRead !== TAG_LEN) throw new Error("Encrypted archive auth tag missing");
  } finally {
    await handle.close();
  }

  const key = await deriveKey(passphrase, salt);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const cipherEnd = info.size - TAG_LEN - 1;
  try {
    const source = createReadStream(inputPath, { start: HEADER_LEN, end: cipherEnd });
    const output = createWriteStream(outputPath, { flags: "wx", mode: 0o600 });
    await pipeline(source, decipher, output);
    key.fill(0);
    return { decrypted: true, outputPath };
  } catch {
    key.fill(0);
    await rm(outputPath, { force: true }).catch(() => {});
    throw new Error("Wrong passphrase or corrupted encrypted backup archive");
  }
}
