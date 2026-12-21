export function assertDisposableTestDatabase(rawUrl = process.env.DATABASE_URL) {
  if (!rawUrl) throw new Error("Test refused: set DATABASE_URL to a disposable _test or _bench database");
  let url;
  try { url = new URL(rawUrl); } catch { throw new Error("Test refused: DATABASE_URL is invalid"); }
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!/(?:_test|_bench)$/.test(database)) throw new Error(`Test refused: effective database ${database || "(missing)"} must end with _test or _bench`);
  console.log(`[test-db] host=${url.hostname}:${url.port || 3306} database=${database}`);
  return { url, host: url.hostname, database };
}
