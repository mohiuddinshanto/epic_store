export function requireConfirmedDatabase(
  rawUrl: string | undefined,
  args?: readonly string[],
  allowedSuffixes?: readonly string[],
): { url: URL; database: string; host: string };
