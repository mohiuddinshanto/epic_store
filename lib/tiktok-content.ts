type TikTokContentInput = Record<string, unknown>;

/** Convert the shared store event shape to TikTok's web Pixel / Events API shape. */
export function tiktokEventProperties(input: Record<string, unknown>): Record<string, unknown> {
  const sourceContents = Array.isArray(input.contents) ? input.contents : [];
  const sourceIds = Array.isArray(input.content_ids) ? input.content_ids : [];
  const topName = typeof input.content_name === "string" ? input.content_name : "";
  const contents = sourceContents.flatMap((raw, index) => {
    const item = raw && typeof raw === "object" ? raw as TikTokContentInput : {};
    const rawId = item.content_id ?? item.id ?? sourceIds[index];
    const content_id = typeof rawId === "string" ? rawId.trim() : "";
    if (!content_id) return [];
    const rawPrice = item.price ?? item.item_price;
    const price = typeof rawPrice === "number" && Number.isFinite(rawPrice) && rawPrice >= 0 ? rawPrice : 0;
    const rawQuantity = item.quantity;
    const quantity = typeof rawQuantity === "number" && Number.isFinite(rawQuantity) && rawQuantity > 0 ? Math.floor(rawQuantity) : 1;
    const itemName = typeof item.content_name === "string" ? item.content_name : topName;
    return [{ content_id, ...(itemName ? { content_name: itemName } : {}), price, quantity }];
  });

  if (!contents.length) {
    for (const rawId of sourceIds) {
      const content_id = typeof rawId === "string" ? rawId.trim() : "";
      if (content_id) contents.push({ content_id, ...(topName ? { content_name: topName } : {}), price: 0, quantity: 1 });
    }
  }

  const { content_ids: _ids, contents: _contents, ...rest } = input;
  return contents.length
    ? { ...rest, content_type: "product", content_ids: contents.map((item) => item.content_id), contents }
    : rest;
}
