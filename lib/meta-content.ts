export type MetaProductLine = {
  id?: string | null;
  quantity?: number;
  price?: number;
};

/** Use the stable product ID for Meta catalog matching; SKU is optional and may change. */
export function metaProductContent(items: MetaProductLine[]) {
  const contents = items.flatMap((item) => {
    const id = typeof item.id === "string" ? item.id.trim().split("__", 1)[0] : "";
    if (!id) return [];
    const quantity = Number.isFinite(item.quantity) && (item.quantity ?? 0) > 0 ? Math.floor(item.quantity!) : 1;
    const price = Number.isFinite(item.price) && (item.price ?? 0) >= 0 ? item.price! : 0;
    return [{ id, quantity, item_price: price }];
  });

  return { content_type: "product" as const, content_ids: contents.map((item) => item.id), contents };
}
