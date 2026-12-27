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
  FiCheckCircle,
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

type CheckoutField = { enabled: boolean; required: boolean; label: string; placeholder: string };
type CheckoutForm = Record<string, CheckoutField>;

type ShippingConfig = {
  defaultCharge?: number;
  freeAbove?: number | null;
  zones?: { name?: string; charge?: number; districts?: string[] }[];
  options?: { id?: string; name?: string; charge?: number }[];
};

const FALLBACK_SHIPPING = 80;

const DEFAULT_CHECKOUT_FORM: CheckoutForm = {
  name: { enabled: true, required: true, label: "Full name", placeholder: "আপনার নাম লিখুন" },
  phone: { enabled: true, required: true, label: "Mobile number", placeholder: "01XXXXXXXXX" },
  email: { enabled: true, required: false, label: "Email address (optional)", placeholder: "you@example.com" },
  address: { enabled: true, required: true, label: "Delivery address", placeholder: "House 12, Road 5, Block B" },
  district: { enabled: true, required: true, label: "District", placeholder: "Dhaka" },
  division: { enabled: true, required: true, label: "Division", placeholder: "Dhaka" },
};

const FIELD_META: Record<string, { icon?: ReactNode; full?: boolean }> = {
  name: { icon: <FiUser className="text-gray-400" /> },
  phone: { icon: <FiPhone className="text-gray-400" /> },
  email: { icon: <FiMail className="text-gray-400" /> },
  address: { icon: <FiMapPin className="text-gray-400" />, full: true },
  district: {},
  division: {},
};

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

  return (
    <main className="checkout-page">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <Link href="/" className="brand">
          EPIC<span>.</span>
        </Link>
        <Link href="/" className="back-link" style={{ margin: 0 }}>
          <FiArrowLeft /> Return to Store
        </Link>
      </div>

      {optionsLoading ? (
        <CheckoutSkeleton />
      ) : (
      <div className="checkout-grid">
        {/* Left Column: Shipping & Payment Form */}
        <div className="checkout-card">
          <span className="eyebrow">
            <FiLock /> SECURE CHECKOUT
          </span>
          <h2>Shipping & Payment Details</h2>

          <form onSubmit={submit} onChange={recordCheckout} style={{ display: "grid", gap: "24px" }}>
            <p className="text-xs text-gray-500" role="note">If you leave checkout before placing your order, the contact details and cart you entered may be kept for up to 30 days so the store can follow up. This checkout record is removed automatically after 30 days.</p>
            <div className="form-grid">
              {Object.entries(form)
                .filter(([, field]) => field.enabled)
                .map(([key, field]) => (
                  <Input
                    key={key}
                    className={FIELD_META[key]?.full ? "full" : undefined}
                    {...(key === "email" ? { type: "email" } : {})}
                    name={key}
                    label={field.label}
                    placeholder={field.placeholder}
                    isRequired={Boolean(field.required)}
                    startContent={FIELD_META[key]?.icon}
                    {...(key === "district" ? { value: districtValue, onValueChange: setDistrictValue } : {})}
                    {...(key === "division" ? { value: divisionValue, onValueChange: setDivisionValue } : {})}
                  />
                ))}
            </div>

            {shippingOptions.length > 0 && (
              <div>
                <label style={{ display: "block", fontSize: "0.9rem", fontWeight: 700, marginBottom: "10px" }}>Shipping Method</label>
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
                Select Payment Method
              </label>
              <div className="payment-methods-grid">
                {methods.map((method) => (
                  <div
                    key={method.id}
                    className={`payment-card ${selectedMethod === method.id ? "selected" : ""}`}
                    onClick={() => setSelectedMethod(method.id)}
                  >
                    <FiCreditCard />
                    <span>{method.label}</span>
                  </div>
                ))}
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
              className="font-bold shadow-lg mt-4"
            >
              অর্ডার করুন — {money(totalAmount)}
            </Button>
          </form>
        </div>

        {/* Right Column: Order Summary Sidebar */}
        <aside className="order-summary">
          <h2>অর্ডার সারসংক্ষেপ</h2>

          {cart.length === 0 ? (
            <p style={{ color: "var(--muted)" }}>Your bag is empty.</p>
          ) : (
            <div style={{ display: "grid", gap: "14px", marginBottom: "20px" }}>
              {cart.map((item, idx) => (
                <div
                  key={`${item.id}-${item.variationId ?? ""}-${idx}`}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    fontSize: "0.92rem",
                  }}
                >
                  <div>
                    <strong style={{ display: "block" }}>{item.name}</strong>
                    <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>Qty: {item.qty} <button type="button" aria-label="কমান" onClick={() => { const next = cart.map((i) => i === item ? { ...i, qty: i.qty - 1 } : i).filter((i) => i.qty > 0); setCart(next); localStorage.setItem("epic-cart", JSON.stringify(next)); dispatchCartUpdated(); }}>−</button> <button type="button" aria-label="বাড়ান" onClick={() => { const next = cart.map((i) => i === item ? { ...i, qty: i.qty + 1 } : i); setCart(next); localStorage.setItem("epic-cart", JSON.stringify(next)); dispatchCartUpdated(); }}>+</button> <button type="button" onClick={() => { const next = cart.filter((i) => i !== item); setCart(next); localStorage.setItem("epic-cart", JSON.stringify(next)); dispatchCartUpdated(); }}>মুছুন</button></span>
                  </div>
                  <span style={{ fontWeight: 700 }}>{money(item.price * item.qty)}</span>
                </div>
              ))}
            </div>
          )}

          {/* Coupon Code Field */}
          <div style={{ display: "flex", gap: "8px", marginBottom: "20px" }}>
            <Input
              placeholder="Promo / Coupon code"
              value={couponCode}
              onChange={(e) => setCouponCode(e.target.value)}
              startContent={<FiTag />}
            />
            <Button
              variant="flat"
              color="primary"
              isLoading={validatingCoupon}
              onPress={applyCoupon}
              isDisabled={!couponCode.trim()}
            >
              Apply
            </Button>
          </div>

          <div className="summary-row">
            <span>Subtotal</span>
            <strong>{money(subtotal)}</strong>
          </div>

          {discountAmount > 0 && (
            <div className="summary-row" style={{ color: "#059669" }}>
              <span>Discount</span>
              <strong>- {money(discountAmount)}</strong>
            </div>
          )}

          <div className="summary-row">
            <span>{shippingOptions.length ? (shippingOptions.find((option, index) => String(option.id ?? index) === selectedShipping)?.name ?? "Shipping") : "Nationwide Delivery"}</span>
            <strong>{money(shipping)}</strong>
          </div>

          <div className="summary-row total">
            <span>Total Amount</span>
            <strong style={{ color: "var(--primary)" }}>{money(totalAmount)}</strong>
          </div>

          <div
            style={{
              marginTop: "24px",
              padding: "14px",
              background: "#ffffff",
              borderRadius: "12px",
              border: "1px solid var(--border)",
              display: "flex",
              alignItems: "center",
              gap: "10px",
              fontSize: "0.8rem",
              color: "var(--muted)",
            }}
          >
            <FiShield style={{ color: "#059669", fontSize: "1.3rem" }} />
            <span>Encrypted checkout. Your personal data is protected.</span>
          </div>
        </aside>
      </div>
      )}
    </main>
  );
}
