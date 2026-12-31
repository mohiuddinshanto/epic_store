"use client";

import { Button, Input } from "@heroui/react";
import Link from "next/link";
import { FormEvent, useEffect, useRef, useState, type ReactNode } from "react";
import toast from "react-hot-toast";
import { CheckoutSkeleton } from "../../components/skeletons";
import { emitMeta, readMetaCookies } from "../../lib/meta-events";
import { metaProductContent } from "../../lib/meta-content";
import { dispatchCartUpdated } from "../../lib/cart-events";
import { readOrderSourceCapture } from "../../api/order-source";
import {
  FiArrowLeft,
  FiCheck,
  FiCheckCircle,
  FiChevronDown,
  FiCreditCard,
  FiLock,
  FiMail,
  FiMapPin,
  FiPhone,
  FiShield,
  FiTag,
  FiUser,
} from "react-icons/fi";

const apiUrl = "";

type CartItem = {
  id: string;
  name: string;
  price: number;
  qty: number;
  categoryId: string;
  categoryIds?: string[];
  images?: string[];
  variationId?: string;
  sku?: string;
};

type Method = { id: string; label: string };

type ProductOption = {
  id: string;
  name: string;
  productType?: string;
  attributes?: { id: string; name: string; values: { id: string; value: string }[] }[];
  variations?: {
    id: string;
    name: string;
    sku?: string | null;
    price: number;
    salePrice?: number | null;
    stock: number;
    manageStock?: boolean;
    attributes: { attributeId: string; valueId: string; value: { value: string } }[];
  }[];
};

const PAYMENT_HINTS: Record<string, string> = {
  COD: "পণ্য হাতে পেয়ে টাকা পরিশোধ করুন",
  bKash: "বিকাশ মোবাইল ব্যাংকিং",
  Nagad: "নগদ মোবাইল ব্যাংকিং",
  SSLCommerz: "কার্ড / মোবাইল ব্যাংকিং",
};

type CheckoutField = { enabled: boolean; required: boolean; label: string; placeholder: string; width?: "half" | "full" };
type CheckoutForm = Record<string, CheckoutField>;

type ShippingConfig = {
  defaultCharge?: number;
  freeAbove?: number | null;
  zones?: { name?: string; charge?: number; districts?: string[] }[];
  options?: { id?: string; name?: string; charge?: number }[];
};

const FALLBACK_SHIPPING = 80;

const DEFAULT_CHECKOUT_FORM: CheckoutForm = {
  name: { enabled: true, required: true, label: "নাম", placeholder: "আপনার নাম লিখুন", width: "full" },
  phone: { enabled: true, required: true, label: "মোবাইল নাম্বার দিন", placeholder: "মোবাইল নাম্বার দিন", width: "full" },
  email: { enabled: true, required: false, label: "ইমেইল (ঐচ্ছিক)", placeholder: "you@example.com", width: "full" },
  address: { enabled: true, required: true, label: "সম্পূর্ণ ঠিকানা", placeholder: "সম্পূর্ণ ঠিকানা", width: "full" },
  district: { enabled: true, required: true, label: "জেলা", placeholder: "জেলার নাম", width: "full" },
  division: { enabled: true, required: true, label: "বিভাগ", placeholder: "বিভাগের নাম", width: "full" },
};

const FIELD_META: Record<string, { icon?: ReactNode; full?: boolean }> = {
  name: { icon: <FiUser className="text-gray-400" /> },
  phone: { icon: <FiPhone className="text-gray-400" /> },
  email: { icon: <FiMail className="text-gray-400" /> },
  address: { icon: <FiMapPin className="text-gray-400" />, full: true },
  district: {},
  division: {},
};

const FIELD_ORDER = ["name", "address", "phone", "email", "district", "division"];

const BANGLA_FIELD_LABELS: Record<string, string> = {
  "Full name": "নাম",
  "Delivery address": "সম্পূর্ণ ঠিকানা",
  "Mobile number": "মোবাইল নাম্বার দিন",
  "Phone": "মোবাইল নাম্বার দিন",
  "Email": "ইমেইল (ঐচ্ছিক)",
  "District": "জেলা",
  "Division": "বিভাগ",
};

const BANGLA_FIELD_PLACEHOLDERS: Record<string, string> = {
  "Rahim Ahmed": "আপনার নাম লিখুন",
  "House 12, Road 5, Block B": "সম্পূর্ণ ঠিকানা",
  "01712345678": "মোবাইল নাম্বার দিন",
};

const attributeLabel = (name: string) =>
  /size|সাইজ/i.test(name) ? "সাইজ" : /colou?r|কালার|রঙ/i.test(name) ? "কালার" : name;

const money = (value: number) => "৳ " + value.toLocaleString("en-BD");

function computeShipping(subtotal: number, config: ShippingConfig | null, district: string, division: string): number {
  if (!subtotal) return 0;
  const freeAbove = config?.freeAbove;
  if (typeof freeAbove === "number" && freeAbove > 0 && subtotal >= freeAbove) return 0;
  const d = district.trim().toLowerCase();
  const v = division.trim().toLowerCase();
  const match = (config?.zones ?? []).find((zone) =>
    (zone.districts ?? []).some((entry) => {
      const target = entry.trim().toLowerCase();
      return target !== "" && (target === d || target === v);
    }),
  );
  const charge = match?.charge ?? config?.defaultCharge;
  return typeof charge === "number" && charge >= 0 ? charge : FALLBACK_SHIPPING;
}

export default function CheckoutPage() {
  const [cart, setCart] = useState<CartItem[]>([]);
  const [methods, setMethods] = useState<Method[]>([]);
  const [selectedMethod, setSelectedMethod] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [couponCode, setCouponCode] = useState("");
  const [discountAmount, setDiscountAmount] = useState(0);
  const [couponId, setCouponId] = useState<string | null>(null);
  const [validatingCoupon, setValidatingCoupon] = useState(false);
  const [form, setForm] = useState<CheckoutForm>(DEFAULT_CHECKOUT_FORM);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [shippingConfig, setShippingConfig] = useState<ShippingConfig | null>(null);
  const [selectedShipping, setSelectedShipping] = useState("");
  const [districtValue, setDistrictValue] = useState("");
  const [divisionValue, setDivisionValue] = useState("");
  const [checkoutSessionId, setCheckoutSessionId] = useState("");
  const [attributeSelection, setAttributeSelection] = useState<"card" | "checkout">("card");
  const [productOptions, setProductOptions] = useState<Record<string, ProductOption>>({});
  const optionsFetchedFor = useRef("");
  const abandonTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const checkoutEventSent = useRef(false);

  const subtotal = cart.reduce((sum, item) => sum + item.price * item.qty, 0);
  const shippingOptions = shippingConfig?.options ?? [];
  const shipping = shippingOptions.length
    ? (shippingOptions.find((option, index) => String(option.id ?? index) === selectedShipping)?.charge ?? 0)
    : computeShipping(subtotal, shippingConfig, districtValue, divisionValue);
  const totalAmount = Math.max(0, subtotal - discountAmount + shipping);

  useEffect(() => {
    if (!cart.length || !checkoutSessionId || checkoutEventSent.current) return;
    checkoutEventSent.current = true;
    const checkoutEventId = emitMeta("InitiateCheckout", { ...metaProductContent(cart.map((item) => ({ id: item.id, sku: item.sku, quantity: item.qty, price: item.price }))), num_items: cart.reduce((sum, item) => sum + item.qty, 0), value: cart.reduce((sum, item) => sum + item.price * item.qty, 0), currency: "BDT" });
    sessionStorage.setItem(`epic-checkout-event-id:${checkoutSessionId}`, checkoutEventId);
    sessionStorage.setItem(`epic-checkout-event-time:${checkoutSessionId}`, String(Math.floor(Date.now() / 1000)));
  }, [cart, checkoutSessionId]);

  useEffect(() => {
    let sessionId = sessionStorage.getItem("epic-checkout-session");
    if (!sessionId) { sessionId = crypto.randomUUID(); sessionStorage.setItem("epic-checkout-session", sessionId); }
    setCheckoutSessionId(sessionId);
    try {
      const stored = JSON.parse(localStorage.getItem("epic-cart") ?? "[]");
      setCart(stored);
    } catch {}

    fetch(apiUrl + "/api/store/checkout-options")
      .then((response) => response.json())
      .then((data) => {
        const fetchedMethods = data.methods ?? [];
        if (fetchedMethods.length) {
          setMethods(fetchedMethods);
          setSelectedMethod(fetchedMethods[0].id);
        } else {
          setMethods([]);
          setSelectedMethod("");
        }
        const savedForm = data.form ?? {};
        const mergedForm = Object.fromEntries(
          Object.keys(DEFAULT_CHECKOUT_FORM).map((key) => [
            key,
            { ...DEFAULT_CHECKOUT_FORM[key], ...(savedForm[key] ?? {}) },
          ]),
        );
        if (Object.keys(mergedForm).length) setForm(mergedForm);
        setAttributeSelection(data.attributeSelection === "checkout" ? "checkout" : "card");
        const nextShippingConfig = data.shippingConfig ?? null;
        setShippingConfig(nextShippingConfig);
        const nextOptions = nextShippingConfig?.options ?? [];
        if (nextOptions.length) setSelectedShipping(String(nextOptions[0].id ?? 0));
      })
      .catch(() => {
        setMethods([]);
        setSelectedMethod("");
      })
      .finally(() => setOptionsLoading(false));
  }, []);

  const productIdOf = (item: CartItem) => item.id.split("__")[0];
  const attributeAtCheckout = attributeSelection === "checkout";

  useEffect(() => {
    if (!attributeAtCheckout || !cart.length) return;
    const ids = [...new Set(cart.map(productIdOf))].sort().join(",");
    if (optionsFetchedFor.current === ids) return;
    optionsFetchedFor.current = ids;
    fetch(apiUrl + "/api/products")
      .then((response) => response.json())
      .then((list) => {
        if (!Array.isArray(list)) return;
        const map: Record<string, ProductOption> = {};
        for (const product of list as ProductOption[]) map[product.id] = product;
        setProductOptions(map);
      })
      .catch(() => { optionsFetchedFor.current = ""; });
  }, [attributeAtCheckout, cart]);

  const needsOptionChoice = (item: CartItem) => {
    if (!attributeAtCheckout) return false;
    const product = productOptions[productIdOf(item)];
    if (!product) return Object.keys(productOptions).length === 0;
    if (product.productType !== "VARIABLE" || !(product.variations?.length)) return false;
    return !product.variations.some((variation) => variation.id === item.variationId);
  };

  function chooseVariation(item: CartItem, attributeId: string, valueId: string) {
    const product = productOptions[productIdOf(item)];
    if (!product?.variations?.length) return;
    const current = product.variations.find((variation) => variation.id === item.variationId);
    const wanted: Record<string, string> = {};
    for (const link of current?.attributes ?? []) wanted[link.attributeId] = link.valueId;
    wanted[attributeId] = valueId;
    const match = product.variations.find((variation) =>
      variation.attributes.every((link) => !wanted[link.attributeId] || wanted[link.attributeId] === link.valueId),
    );
    if (!match) {
      toast.error("এই অপশনটি পাওয়া যাচ্ছে না, অন্য একটি সিলেক্ট করুন");
      return;
    }
    if (match.manageStock !== false && match.stock <= 0) {
      toast.error("এই অপশনটি স্টকে নেই");
      return;
    }
    const price = Number(match.salePrice && match.salePrice < match.price ? match.salePrice : match.price);
    const nextId = `${product.id}__${match.id}`;
    const chosenValues = match.attributes
      .map((link) => product.attributes?.find((attribute) => attribute.id === link.attributeId)?.values.find((value) => value.id === link.valueId)?.value)
      .filter(Boolean)
      .join(", ");
    const updatedItem: CartItem = {
      ...item,
      id: nextId,
      name: chosenValues ? `${product.name} (${chosenValues})` : product.name,
      price,
      variationId: match.id,
      sku: match.sku ?? item.sku,
    };
    let merged = false;
    const next = cart.flatMap((entry) => {
      if (entry === item) return [updatedItem];
      if (entry.id === nextId && !merged) {
        merged = true;
        return [];
      }
      return [entry];
    }).map((entry) => (merged && entry === updatedItem
      ? { ...entry, qty: entry.qty + (cart.find((c) => c.id === nextId && c !== item)?.qty ?? 0) }
      : entry));
    setCart(next);
    localStorage.setItem("epic-cart", JSON.stringify(next));
    dispatchCartUpdated();
    setDiscountAmount(0);
    setCouponId(null);
  }

  function recordCheckout(event: React.ChangeEvent<HTMLFormElement>) {
    if (!checkoutSessionId || !cart.length) return;
    const fd = new FormData(event.currentTarget);
    const details = Object.fromEntries(fd.entries());
    if (abandonTimer.current) clearTimeout(abandonTimer.current);
    abandonTimer.current = setTimeout(() => {
      fetch(apiUrl + "/api/checkout/abandoned", { method: "POST", headers: { "Content-Type": "application/json" }, keepalive: true,
        body: JSON.stringify({ sessionId: checkoutSessionId, name: details.name, phone: details.phone, email: details.email, address: details.address, items: cart.map(({ name, qty, price }) => ({ name, qty, price })), total: totalAmount, orderSource: readOrderSourceCapture() }) }).catch(() => {});
    }, 700);
  }

  async function applyCoupon() {
    if (!couponCode.trim()) return;
    setValidatingCoupon(true);
    try {
      const categoryIds = [...new Set(cart.flatMap((i) => i.categoryIds ?? [i.categoryId]))];
      const res = await fetch(apiUrl + "/api/coupons/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: couponCode, subtotal, categoryIds }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Invalid coupon");

      setDiscountAmount(data.discount);
      setCouponId(data.id);
      toast.success(`কুপন প্রয়োগ করা হয়েছে! ৳ ${data.discount} ছাড় পেয়েছেন।`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Coupon invalid");
      setDiscountAmount(0);
      setCouponId(null);
    } finally {
      setValidatingCoupon(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!cart.length) {
      toast.error("Your bag is empty");
      return;
    }
    if (cart.some(needsOptionChoice)) {
      toast.error("অর্ডারের আগে প্রতিটি পণ্যের অপশন (সাইজ/কালার) সিলেক্ট করুন");
      return;
    }
    const enabledFields = Object.entries(form).filter(([, field]) => field.enabled);
    if (!enabledFields.length) {
      toast.error("Checkout form is not loaded. Please refresh and try again.");
      return;
    }

    setSaving(true);
    const fd = new FormData(event.currentTarget);

    try {
      const response = await fetch(apiUrl + "/api/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          tracking: {
            ...readMetaCookies(),
            orderSource: readOrderSourceCapture(),
            sourceUrl: `${window.location.origin}/order-success`,
            checkoutSourceUrl: window.location.href,
            checkoutEventId: sessionStorage.getItem(`epic-checkout-event-id:${checkoutSessionId}`),
            checkoutEventTime: Number(sessionStorage.getItem(`epic-checkout-event-time:${checkoutSessionId}`)) || undefined,
            checkoutData: { ...metaProductContent(cart.map((item) => ({ id: item.id, sku: item.sku, quantity: item.qty, price: item.price }))), num_items: cart.reduce((sum, item) => sum + item.qty, 0), value: subtotal, currency: "BDT" },
          },
          checkoutSessionId,
          paymentMethod: selectedMethod,
          subtotal,
          shippingCharge: shipping,
          discountAmount: discountAmount || undefined,
          couponId: couponId || undefined,
          totalAmount,
          shippingDetails: {
            ...Object.fromEntries(
            enabledFields
              .map(([key]) => [key, fd.get(key)]),
            ),
            ...(shippingOptions.length ? { shippingOptionId: selectedShipping } : {}),
          },
          orderItems: cart.map((item) => {
            // Older storefronts stored variation cart IDs as product__variation,
            // while product pages store the product ID and variationId separately.
            const [encodedProductId, encodedVariationId] = item.id.split("__");
            const variationId = item.variationId || encodedVariationId || undefined;
            return {
            productId: variationId ? encodedProductId : item.id,
            name: item.name,
            qty: item.qty,
            price: item.price,
            categoryId: item.categoryId,
            variationId,
            sku: item.sku,
          }; }),
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        if (data.code === "PRODUCT_REMOVED" && typeof data.productId === "string") {
          const staleId = data.productId;
          const cleanCart = cart.filter((item) => item.id !== staleId && item.id.split("__")[0] !== staleId);
          localStorage.setItem("epic-cart", JSON.stringify(cleanCart));
          dispatchCartUpdated();
          setCart(cleanCart);
          toast.error(data.error ?? "A removed product was cleared from your cart.");
          return;
        }
        if (data.code === "PRODUCT_INACTIVE" && typeof data.productId === "string") {
          const staleId = data.productId;
          const cleanCart = cart.filter((item) => item.id !== staleId && item.id.split("__")[0] !== staleId);
          localStorage.setItem("epic-cart", JSON.stringify(cleanCart));
          dispatchCartUpdated();
          setCart(cleanCart);
          toast.error(data.error ?? "An inactive product was cleared from your cart.");
          return;
        }
        if (["VARIATION_UNAVAILABLE", "INVALID_VARIATION"].includes(data.code) && typeof data.productId === "string" && typeof data.variationId === "string") {
          const cleanCart = cart.filter((item) => !(item.id.split("__")[0] === data.productId && (item.variationId === data.variationId || item.id.split("__")[1] === data.variationId)));
          localStorage.setItem("epic-cart", JSON.stringify(cleanCart));
          dispatchCartUpdated();
          setCart(cleanCart);
          toast.error(data.error ?? "An unavailable option was cleared from your cart.");
          return;
        }
        throw new Error(data.message ?? data.error ?? "Order creation failed");
      }

      localStorage.removeItem("epic-cart");
      dispatchCartUpdated();
      setCart([]);
      sessionStorage.setItem("epic-last-order", JSON.stringify(data));
      toast.success("অর্ডারটি সফলভাবে সম্পন্ন হয়েছে!");
      window.location.href = "/order-success";
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "অর্ডার করা যায়নি");
    } finally {
      setSaving(false);
    }
  }

  // One common selector per attribute type (e.g. a single Size for every
  // panjabi in the cart): choosing a value applies it to all variable items.
  const variableCartItems = attributeAtCheckout
    ? cart.filter((item) => {
        const product = productOptions[productIdOf(item)];
        return product?.productType === "VARIABLE" && product.attributes?.length && product.variations?.length;
      })
    : [];
  const commonAttributeTypes = (() => {
    const types = new Map<string, { name: string; productCount: number; values: Map<string, number> }>();
    for (const item of variableCartItems) {
      const product = productOptions[productIdOf(item)]!;
      for (const attribute of product.attributes ?? []) {
        const type = types.get(attribute.name) ?? { name: attribute.name, productCount: 0, values: new Map<string, number>() };
        type.productCount += 1;
        for (const value of attribute.values) {
          const inStock = product.variations!.some(
            (variation) =>
              variation.attributes.some((link) => link.attributeId === attribute.id && link.valueId === value.id) &&
              (variation.manageStock === false || variation.stock > 0),
          );
          if (inStock) type.values.set(value.value, (type.values.get(value.value) ?? 0) + 1);
        }
        types.set(attribute.name, type);
      }
    }
    return [...types.values()].map((type) => {
      const allValues = [...type.values.entries()].map(([value, availableIn]) => ({ value, availableIn }));
      const common = allValues.filter((entry) => entry.availableIn >= type.productCount);
      return { name: type.name, productCount: type.productCount, values: common.length ? common : allValues, hasCommon: common.length > 0 };
    });
  })();
  const commonSelectedValue = (attributeName: string) => {
    const chosen = variableCartItems.map((item) => {
      const product = productOptions[productIdOf(item)]!;
      const attribute = product.attributes?.find((entry) => entry.name === attributeName);
      if (!attribute) return null;
      const current = product.variations?.find((variation) => variation.id === item.variationId);
      const valueId = current?.attributes.find((link) => link.attributeId === attribute.id)?.valueId;
      return attribute.values.find((value) => value.id === valueId)?.value ?? "";
    }).filter((value) => value !== null);
    return chosen.length && chosen.every((value) => value && value === chosen[0]) ? (chosen[0] as string) : "";
  };

  function applyCommonAttribute(attributeName: string, valueLabel: string) {
    const failed: string[] = [];
    const next: CartItem[] = [];
    for (const item of cart) {
      const product = productOptions[productIdOf(item)];
      const attribute = product?.attributes?.find((entry) => entry.name === attributeName);
      const value = attribute?.values.find((entry) => entry.value === valueLabel);
      if (!product?.variations?.length || !attribute || !value) {
        next.push(item);
        continue;
      }
      const current = product.variations.find((variation) => variation.id === item.variationId);
      const wanted: Record<string, string> = {};
      for (const link of current?.attributes ?? []) wanted[link.attributeId] = link.valueId;
      wanted[attribute.id] = value.id;
      const match = product.variations.find(
        (variation) =>
          variation.attributes.every((link) => !wanted[link.attributeId] || wanted[link.attributeId] === link.valueId) &&
          (variation.manageStock === false || variation.stock > 0),
      );
      if (!match) {
        failed.push(product.name);
        next.push(item);
        continue;
      }
      const chosenValues = match.attributes
        .map((link) => product.attributes?.find((entry) => entry.id === link.attributeId)?.values.find((entry) => entry.id === link.valueId)?.value)
        .filter(Boolean)
        .join(", ");
      const updated: CartItem = {
        ...item,
        id: `${product.id}__${match.id}`,
        name: chosenValues ? `${product.name} (${chosenValues})` : product.name,
        price: Number(match.salePrice && match.salePrice < match.price ? match.salePrice : match.price),
        variationId: match.id,
        sku: match.sku ?? item.sku,
      };
      const existing = next.find((entry) => entry.id === updated.id);
      if (existing) existing.qty += updated.qty;
      else next.push(updated);
    }
    setCart(next);
    localStorage.setItem("epic-cart", JSON.stringify(next));
    dispatchCartUpdated();
    setDiscountAmount(0);
    setCouponId(null);
    if (failed.length) toast.error(`এই ${attributeLabel(attributeName)} এই পণ্যে পাওয়া যাচ্ছে না: ${failed.join(", ")}`);
  }

  const orderedFields = Object.entries(form)
    .filter(([, field]) => field.enabled)
    .sort(([a], [b]) => FIELD_ORDER.indexOf(a) - FIELD_ORDER.indexOf(b));
  const nameFields = orderedFields.filter(([key]) => key === "name");
  const restFields = orderedFields.filter(([key]) => key !== "name");
  const renderField = ([key, field]: [string, CheckoutField]) => (
    <Input
      key={key}
      className={(field.width ? field.width === "full" : FIELD_META[key]?.full) ? "full" : undefined}
      {...(key === "email" ? { type: "email" } : {})}
      name={key}
      label={BANGLA_FIELD_LABELS[field.label] ?? field.label}
      labelPlacement="outside"
      placeholder={BANGLA_FIELD_PLACEHOLDERS[field.placeholder] ?? field.placeholder}
      isRequired={Boolean(field.required)}
      variant="bordered"
      radius="lg"
      classNames={{
        label: "text-sm font-semibold text-gray-800 pb-1",
        inputWrapper: "bg-white border-gray-300 shadow-none h-12 data-[hover=true]:border-gray-400 group-data-[focus=true]:border-violet-500",
        input: "text-[15px] !border-0 !outline-none !ring-0 !shadow-none bg-transparent focus:!border-0 focus:!outline-none focus:!ring-0 focus:!shadow-none focus-visible:!border-0 focus-visible:!outline-none focus-visible:!ring-0 focus-visible:!shadow-none",
      }}
      {...(key === "district" ? { value: districtValue, onValueChange: setDistrictValue } : {})}
      {...(key === "division" ? { value: divisionValue, onValueChange: setDivisionValue } : {})}
    />
  );

  return (
    <main className="checkout-page">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px" }}>
        <h1 style={{ margin: 0, fontSize: "1.55rem", fontWeight: 800, letterSpacing: "-0.01em", color: "var(--ink)" }}>চেকাউট</h1>
        <Link href="/" className="back-link" style={{ margin: 0 }}>
          <FiArrowLeft /> স্টোরে ফিরুন
        </Link>
      </div>

      {optionsLoading ? (
        <CheckoutSkeleton />
      ) : (
      <div className="checkout-grid">
        {/* Left Column: Shipping & Payment Form */}
        <div className="checkout-card">
          <h2>বিলিং তথ্য</h2>

          <form onSubmit={submit} onChange={recordCheckout} style={{ display: "grid", gap: "20px" }}>
            {nameFields.length > 0 && <div className="form-grid">{nameFields.map(renderField)}</div>}

            {commonAttributeTypes.length > 0 && (
              <div style={{ display: "grid", gap: "14px" }}>
                {commonAttributeTypes.map((type) => {
                  const selectedValue = commonSelectedValue(type.name);
                  return (
                    <label key={type.name} style={{ display: "grid", gap: "6px" }}>
                      <span style={{ fontSize: "0.875rem", fontWeight: 600, color: "#1f2937" }}>
                        {attributeLabel(type.name)} সিলেক্ট করুন <span style={{ color: "#dc2626" }}>*</span>
                        {variableCartItems.length > 1 && (
                          <span style={{ fontWeight: 500, color: "#9ca3af" }}> (সব পণ্যের জন্য একই {attributeLabel(type.name)})</span>
                        )}
                      </span>
                      <span style={{ position: "relative", display: "block" }}>
                        <select
                          aria-label={`${type.name} সিলেক্ট করুন`}
                          value={selectedValue}
                          onChange={(event) => applyCommonAttribute(type.name, event.target.value)}
                          style={{
                            width: "100%",
                            height: "48px",
                            appearance: "none",
                            padding: "0 36px 0 14px",
                            borderRadius: "10px",
                            border: selectedValue ? "1px solid #d1d5db" : "1px solid #dc2626",
                            background: "#ffffff",
                            fontSize: "0.95rem",
                            color: selectedValue ? "#111827" : "#6b7280",
                            cursor: "pointer",
                            outline: "none",
                          }}
                        >
                          <option value="" disabled>একটি {attributeLabel(type.name)} বাছাই করুন</option>
                          {type.values.map(({ value, availableIn }) => (
                            <option key={value} value={value}>
                              {value}{!type.hasCommon && availableIn < type.productCount ? " (সব পণ্যে নেই)" : ""}
                            </option>
                          ))}
                        </select>
                        <FiChevronDown
                          aria-hidden
                          style={{ position: "absolute", right: "12px", top: "50%", transform: "translateY(-50%)", pointerEvents: "none", color: "#7c3aed" }}
                        />
                      </span>
                    </label>
                  );
                })}
              </div>
            )}

            {restFields.length > 0 && <div className="form-grid">{restFields.map(renderField)}</div>}

            {shippingOptions.length > 0 && (
              <div>
                <label style={{ display: "block", fontSize: "0.9rem", fontWeight: 700, marginBottom: "10px" }}>ডেলিভারি মাধ্যম</label>
                <div className="payment-methods-grid">
                  {shippingOptions.map((option, index) => {
                    const id = String(option.id ?? index);
                    return <div key={id} className={`payment-card ${selectedShipping === id ? "selected" : ""}`} onClick={() => setSelectedShipping(id)}>
                      <FiMapPin /><span>{option.name} — {money(option.charge ?? 0)}</span>
                    </div>;
                  })}
                </div>
              </div>
            )}

            {/* Payment Method Selector */}
            <div>
              <label style={{ display: "block", fontSize: "0.9rem", fontWeight: 700, marginBottom: "10px" }}>
                পেমেন্ট মাধ্যম বাছুন
              </label>
              <div style={{ display: "grid", gap: "10px" }} role="radiogroup" aria-label="Payment method">
                {methods.map((method) => {
                  const active = selectedMethod === method.id;
                  return (
                    <button
                      key={method.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setSelectedMethod(method.id)}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "14px",
                        width: "100%",
                        textAlign: "left",
                        padding: "14px 16px",
                        borderRadius: "16px",
                        border: active ? "2px solid #7c3aed" : "1px solid #e5e7eb",
                        background: active
                          ? "linear-gradient(135deg, #f5f3ff 0%, #eef2ff 55%, #ecfdf5 100%)"
                          : "#ffffff",
                        boxShadow: active ? "0 10px 24px rgba(124, 58, 237, 0.14)" : "0 1px 2px rgba(15, 23, 42, 0.04)",
                        cursor: "pointer",
                        transition: "all .18s ease",
                      }}
                    >
                      <span
                        style={{
                          display: "grid",
                          placeItems: "center",
                          width: "44px",
                          height: "44px",
                          flexShrink: 0,
                          borderRadius: "13px",
                          color: "#ffffff",
                          background: active
                            ? "linear-gradient(135deg, #7c3aed, #4f46e5)"
                            : "linear-gradient(135deg, #9ca3af, #6b7280)",
                          boxShadow: active ? "0 8px 16px rgba(124, 58, 237, 0.35)" : "none",
                          transition: "all .18s ease",
                        }}
                      >
                        <FiCreditCard size={20} />
                      </span>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: "block", fontWeight: 700, fontSize: "0.95rem", color: "var(--ink)" }}>{method.label}</span>
                        <span style={{ display: "block", marginTop: "2px", fontSize: "0.8rem", color: "#6b7280" }}>
                          {PAYMENT_HINTS[method.id] ?? "নিরাপদ পেমেন্ট"}
                        </span>
                      </span>
                      <span
                        style={{
                          display: "grid",
                          placeItems: "center",
                          width: "24px",
                          height: "24px",
                          flexShrink: 0,
                          borderRadius: "999px",
                          border: active ? "2px solid #7c3aed" : "2px solid #d1d5db",
                          background: active ? "#7c3aed" : "transparent",
                          color: "#ffffff",
                          transition: "all .18s ease",
                        }}
                      >
                        {active && <FiCheck size={14} strokeWidth={3} />}
                      </span>
                    </button>
                  );
                })}
              </div>
              {!methods.length && <p className="mt-3 text-sm text-rose-600">No payment methods are currently available. Please contact the store.</p>}
            </div>

            <Button
              type="submit"
              color="primary"
              size="lg"
              fullWidth
              isLoading={saving}
              isDisabled={!cart.length || !methods.length || !selectedMethod}
              className="btn-progress font-bold shadow-lg mt-4"
            >
              অর্ডার করুন — {money(totalAmount)}
            </Button>
            <p className="text-xs text-gray-400" role="note" style={{ margin: 0, textAlign: "center" }}>
              <FiLock style={{ display: "inline", verticalAlign: "-2px" }} /> অর্ডার করলে আমাদের <a href="/policies" target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>রিটার্ন, রিফান্ড, Privacy ও Terms</a> নীতিমালা প্রযোজ্য হবে।
            </p>
          </form>
        </div>

        {/* Right Column: Order Summary Sidebar */}
        <aside className="order-summary">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", marginBottom: "6px" }}>
            <h2>অর্ডার সারসংক্ষেপ</h2>
            {cart.length > 0 && (
              <span style={{ flexShrink: 0, padding: "4px 10px", borderRadius: "999px", background: "#f5f3ff", color: "#6d28d9", fontSize: "0.75rem", fontWeight: 700 }}>
                {cart.reduce((sum, item) => sum + item.qty, 0)}টি পণ্য
              </span>
            )}
          </div>

          {cart.length === 0 ? (
            <p style={{ color: "var(--muted)", margin: "14px 0 4px" }}>আপনার ব্যাগ খালি।</p>
          ) : (
            <div>
              {cart.map((item, idx) => (
                <div
                  key={`${item.id}-${item.variationId ?? ""}-${idx}`}
                  style={{
                    display: "flex",
                    gap: "12px",
                    alignItems: "flex-start",
                    padding: "14px 0",
                    borderBottom: "1px solid #f1f0ea",
                  }}
                >
                  {item.images?.[0] ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={item.images[0]}
                      alt=""
                      style={{ width: "58px", height: "58px", flexShrink: 0, borderRadius: "12px", objectFit: "cover", border: "1px solid #ece9e0", background: "#faf9f5" }}
                    />
                  ) : (
                    <span style={{ display: "grid", placeItems: "center", width: "58px", height: "58px", flexShrink: 0, borderRadius: "12px", border: "1px solid #ece9e0", background: "#faf9f5", color: "#9ca3af" }}>
                      <FiTag size={20} />
                    </span>
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <strong style={{ display: "block", fontSize: "0.92rem", fontWeight: 650, lineHeight: 1.4, color: "var(--ink)" }}>{item.name.replace(/\s*\([^)]*_[^)]*\)\s*$/, "")}</strong>
                    {item.qty > 1 && (
                      <span style={{ display: "block", marginTop: "2px", fontSize: "0.78rem", color: "#9ca3af" }}>{money(item.price)} × {item.qty}</span>
                    )}
                    <span style={{ display: "flex", alignItems: "center", gap: "10px", marginTop: "8px" }}>
                      <span style={{ display: "inline-flex", alignItems: "center", border: "1px solid var(--border)", borderRadius: "999px", overflow: "hidden", background: "var(--surface-alt)" }}>
                        <button type="button" aria-label="কমান" style={{ width: "30px", height: "30px", border: 0, background: "transparent", fontSize: "1rem", cursor: "pointer", color: "var(--ink)" }} onClick={() => { const next = cart.map((i) => i === item ? { ...i, qty: i.qty - 1 } : i).filter((i) => i.qty > 0); setCart(next); localStorage.setItem("epic-cart", JSON.stringify(next)); dispatchCartUpdated(); }}>−</button>
                        <span style={{ minWidth: "24px", textAlign: "center", fontSize: "0.88rem", fontWeight: 700 }}>{item.qty}</span>
                        <button type="button" aria-label="বাড়ান" style={{ width: "30px", height: "30px", border: 0, background: "transparent", fontSize: "1rem", cursor: "pointer", color: "var(--ink)" }} onClick={() => { const next = cart.map((i) => i === item ? { ...i, qty: i.qty + 1 } : i); setCart(next); localStorage.setItem("epic-cart", JSON.stringify(next)); dispatchCartUpdated(); }}>+</button>
                      </span>
                      <button type="button" style={{ border: 0, background: "transparent", padding: 0, fontSize: "0.8rem", fontWeight: 600, color: "#e11d48", cursor: "pointer" }} onClick={() => { const next = cart.filter((i) => i !== item); setCart(next); localStorage.setItem("epic-cart", JSON.stringify(next)); dispatchCartUpdated(); }}>মুছুন</button>
                    </span>
                  </div>
                  <span style={{ flexShrink: 0, fontWeight: 800, fontSize: "0.95rem", color: "var(--ink)" }}>{money(item.price * item.qty)}</span>
                </div>
              ))}
            </div>
          )}

          {/* Coupon Code Field */}
          <div style={{ display: "flex", gap: "8px", margin: "18px 0 4px" }}>
            <Input
              placeholder="কুপন কোড"
              value={couponCode}
              onChange={(e) => setCouponCode(e.target.value)}
              startContent={<FiTag className="text-gray-400" />}
              variant="bordered"
              radius="lg"
              classNames={{ inputWrapper: "bg-white border-gray-300 shadow-none h-11", input: "!border-0 !outline-none !ring-0 !shadow-none bg-transparent focus:!border-0 focus:!outline-none focus:!ring-0 focus:!shadow-none focus-visible:!border-0 focus-visible:!outline-none focus-visible:!ring-0 focus-visible:!shadow-none" }}
            />
            <Button
              variant="flat"
              color="primary"
              isLoading={validatingCoupon}
              onPress={applyCoupon}
              isDisabled={!couponCode.trim()}
              radius="lg"
              className="h-11 font-semibold"
            >
              প্রয়োগ করুন
            </Button>
          </div>

          <div style={{ marginTop: "16px", padding: "14px 16px", borderRadius: "16px", background: "var(--surface-alt)", border: "1px solid var(--border)" }}>
            <div className="summary-row">
              <span>সাবটোটাল</span>
              <strong style={{ color: "var(--ink)" }}>{money(subtotal)}</strong>
            </div>

            {discountAmount > 0 && (
              <div className="summary-row" style={{ color: "#059669" }}>
                <span>ডিসকাউন্ট</span>
                <strong>- {money(discountAmount)}</strong>
              </div>
            )}

            <div className="summary-row">
              <span>{shippingOptions.length ? (shippingOptions.find((option, index) => String(option.id ?? index) === selectedShipping)?.name ?? "ডেলিভারি চার্জ") : "সারাদেশে ডেলিভারি"}</span>
              <strong style={{ color: "var(--ink)" }}>{money(shipping)}</strong>
            </div>

            <div className="summary-row total">
              <span>সর্বমোট</span>
              <strong style={{ color: "#065f46", fontSize: "1.3rem" }}>{money(totalAmount)}</strong>
            </div>
          </div>

          <div
            style={{
              marginTop: "16px",
              padding: "13px 14px",
              background: "var(--surface-alt)",
              borderRadius: "14px",
              border: "1px solid var(--border)",
              display: "flex",
              alignItems: "center",
              gap: "10px",
              fontSize: "0.82rem",
              lineHeight: 1.45,
              color: "var(--ink)",
            }}
          >
            <FiShield style={{ flexShrink: 0, fontSize: "1.25rem" }} />
            <span>ক্যাশ অন ডেলিভারি — পণ্য হাতে পেয়ে টাকা পরিশোধ করুন। আপনার তথ্য সুরক্ষিত।</span>
          </div>
        </aside>
      </div>
      )}
    </main>
  );
}
