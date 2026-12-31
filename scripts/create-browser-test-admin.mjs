// Creates browser-checklist test users in epic_test ONLY (port 3307).
// Refuses any other database. Safe to re-run (upsert by email).
import { resolveTestDatabaseUrl } from "./lib/test-db-url.mjs";

const { url } = resolveTestDatabaseUrl();
const parsed = new URL(url);
if (parsed.pathname !== "/epic_test" || parsed.port !== "3307") {
  console.error(`Refusing: expected epic_test on port 3307, got ${parsed.pathname} port ${parsed.port}`);
  process.exit(2);
}
process.env.DATABASE_URL = url;
const { PrismaClient } = await import("@prisma/client");
const bcrypt = (await import("bcryptjs")).default;
const prisma = new PrismaClient();
try {
  const [{ db }] = await prisma.$queryRawUnsafe("SELECT DATABASE() AS db");
  if (db !== "epic_test") { console.error(`Refusing: connected to ${db}`); process.exit(2); }
  const passwordHash = await bcrypt.hash("EpicTest123!", 10);
  for (const [email, name, role] of [
    ["admin@epic-test.local", "Browser Test Admin", "ADMIN"],
    ["staff@epic-test.local", "Browser Test Staff", "STAFF"],
  ]) {
    await prisma.user.upsert({
      where: { email },
      update: { passwordHash, role, emailVerified: true },
      create: { name, email, passwordHash, role, emailVerified: true },
    });
    console.log(`ready: ${email} (${role})`);
  }
  console.log("Password for both: EpicTest123!");
} finally {
  await prisma.$disconnect();
}
