function normalized(value: string) {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
}

export function orderNameSearchTokens(name: string | null | undefined): string[] {
  const chars = Array.from(normalized(name ?? "").trim());
  if (chars.length < 3) return [];
  const tokens = new Set<string>();
  for (let i = 0; i <= chars.length - 3; i++) tokens.add(`n:${chars.slice(i, i + 3).join("")}`);
  return [...tokens];
}

export function orderPhoneLastFourToken(phone: string | null | undefined): string | undefined {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? `p:${digits.slice(-4)}` : undefined;
}

export function orderSearchTokens(name: string | null | undefined, phone: string | null | undefined): string[] {
  const tokens = orderNameSearchTokens(name);
  const phoneToken = orderPhoneLastFourToken(phone);
  if (phoneToken) tokens.push(phoneToken);
  return [...new Set(tokens)];
}
