import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

function settingsKey() {
  const secret = process.env.SETTINGS_ENC_KEY;
  if (!secret || secret.length < 32) throw new Error("SETTINGS_ENC_KEY must be at least 32 characters");
  return createHash("sha256").update(secret).digest();
}

export function encryptTrackingSecret(value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", settingsKey(), iv);
  const content = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${content.toString("base64")}`;
}

export function decryptTrackingSecret(value?: string | null) {
  if (!value) return undefined;
  const [iv, tag, content] = value.split(".").map(part => Buffer.from(part, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", settingsKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(content), decipher.final()]).toString("utf8");
}

export function maskTrackingSecret(value?: string | null) {
  const plain = decryptTrackingSecret(value);
  return plain ? `${plain.slice(0, 6)}••••` : "";
}
