export function requireConfirmedDatabase(rawUrl, args = process.argv, allowedSuffixes = []) {
  const url = new URL(rawUrl ?? "");
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  const host = `${decodeURIComponent(url.hostname)}:${url.port || 3306}`;
  if (!database) throw new Error("DATABASE_URL must include a database name");
  console.log(`[db-target] host=${host} database=${database}`);
  const confirmation = args.find((argument) => argument.startsWith("--confirm-db="))?.slice("--confirm-db=".length);
  if (!confirmation) throw new Error(`Refusing database write: pass --confirm-db=${database}`);
  if (confirmation !== database) throw new Error(`Refusing database write: confirmation ${confirmation} does not match ${database}`);
  if (allowedSuffixes.length && !allowedSuffixes.some((suffix) => database.endsWith(suffix))) {
    throw new Error(`Refusing database write: target must end with ${allowedSuffixes.join(" or ")}`);
  }
  return { url, database, host };
}
