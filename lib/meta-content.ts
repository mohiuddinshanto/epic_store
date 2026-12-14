export type MetaProductLine = {
  id?: string | null;
  sku?: string | null;
  quantity?: number;
  price?: number;
};

/** Prefer the catalog SKU when present; otherwise use the stable product ID. */
export function metaProductContent(items: MetaProductLine[]) {
  const contents = items.flatMap((item) => {
    const sku = typeof item.sku === "string" ? item.sku.trim() : "";
    const productId = typeof item.id === "string" ? item.id.trim().split("__", 1)[0] : "";
    const id = sku || productId;
    if (!id) return [];
    const quantity = Number.isFinite(item.quantity) && (item.quantity ?? 0) > 0 ? Math.floor(item.quantity!) : 1;
    const price = Number.isFinite(item.price) && (item.price ?? 0) >= 0 ? item.price! : 0;
    return [{ id, quantity, item_price: price }];
  });

  return { content_type: "product" as const, content_ids: contents.map((item) => item.id), contents };
}
