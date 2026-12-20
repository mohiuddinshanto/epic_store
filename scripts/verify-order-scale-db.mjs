import mysql from "mysql2/promise";
import { config } from "dotenv";

config();
const base = new URL(process.env.DATABASE_URL ?? "");
const target = process.argv[2];
if (!["main", "test", "bench"].includes(target)) throw new Error("Usage: node scripts/verify-order-scale-db.mjs main|test|bench");
const mainDatabase = decodeURIComponent(base.pathname.slice(1));
const database = target === "main" ? mainDatabase : `${mainDatabase}_${target}`;
const host = `${base.hostname}:${base.port || 3306}`;
console.log(`[db-read] host=${host} database=${database}`);
const db = await mysql.createConnection({ host: base.hostname, port: Number(base.port || 3306), user: decodeURIComponent(base.username), password: decodeURIComponent(base.password), database, charset: "utf8mb4" });
try {
  const [[orders]] = await db.query("SELECT COUNT(*) AS count FROM `Order`");
  const [[tagged]] = await db.query("SELECT COUNT(*) AS count FROM `Order` WHERE id LIKE 'benchscale\\_%' ESCAPE '\\\\' OR id LIKE 'createbench\\_%' ESCAPE '\\\\'");
  const [[categoryTable]] = await db.query("SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'OrderCategory'");
  const [[categories]] = categoryTable.count ? await db.query("SELECT COUNT(*) AS count FROM OrderCategory") : [[{ count: 0 }]];
  const [migrations] = await db.query("SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL AND migration_name IN ('20261220100000_order_attribution_and_scale','20261220110000_order_search_tokens','20261220120000_staff_order_categories') ORDER BY migration_name");
  console.log(JSON.stringify({ database, orders: Number(orders.count), benchmarkTaggedRows: Number(tagged.count), orderCategoryTableExists: Boolean(categoryTable.count), orderCategoryRows: Number(categories.count), appliedOrderScaleMigrations: migrations.map((row) => row.migration_name) }));
} finally { await db.end(); }
