/** Prevent demo fixtures and demo accounts from ever touching a remote or production database. */
export function assertLocalDemoDatabase(): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Local demo commands are disabled when NODE_ENV=production.");
  }

  if (process.env.LOCAL_DEMO_MODE !== "true") {
    throw new Error("Set LOCAL_DEMO_MODE=true in your local .env before using demo commands.");
  }

  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) throw new Error("DATABASE_URL is required.");

  let hostname: string;
  try {
    hostname = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    throw new Error("DATABASE_URL must be a valid local database URL for demo commands.");
  }

  if (!["localhost", "127.0.0.1", "::1"].includes(hostname)) {
    throw new Error(`Refusing demo command for non-local database host: ${hostname}`);
  }
}
