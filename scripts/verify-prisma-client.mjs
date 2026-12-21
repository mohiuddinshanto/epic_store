import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const url = new URL(process.env.DATABASE_URL ?? "");
const database = decodeURIComponent(url.pathname.slice(1));
if (!database.endsWith("_test")) throw new Error("Read-only Prisma verification is restricted to a _test database");
const prisma = new PrismaClient();
try {
  const result = await prisma.$queryRawUnsafe("SELECT 1 AS ok");
  const users = await prisma.user.count();
  console.log(JSON.stringify({ status: "PASS", database, select1: Number(result[0].ok), userCount: users }, null, 2));
} finally { await prisma.$disconnect(); }
