import "dotenv/config";
import assert from "node:assert/strict";
import { displayOrderSourceMedium, normalizeOrderSource, orderSourceColumns, orderSourceFromStored } from "./order-source";
import { orderNameSearchTokens, orderPhoneLastFourToken, orderSearchTokens } from "./order-search";
import { assertDisposableTestDatabase } from "../scripts/lib/test-db-guard.mjs";

assertDisposableTestDatabase();

const cases = [
  ["fbclid only", { currentTouch: { clickIdType: "fbclid" as const, clickIdValue: "fb.1.test" } }, "Facebook", "Facebook"],
  ["ttclid only", { currentTouch: { clickIdType: "ttclid" as const, clickIdValue: "tt.test" } }, "TikTok", "Paid"],
  ["gclid only", { currentTouch: { clickIdType: "gclid" as const, clickIdValue: "google.test" } }, "Google", "Paid"],
  ["Facebook in-app browser with empty referrer", { currentTouch: { inAppBrowser: true, inAppSource: "Facebook" as const } }, "Facebook", "Facebook"],
  ["Instagram in-app browser", { currentTouch: { inAppBrowser: true, inAppSource: "Instagram" as const } }, "Instagram", "Social"],
  ["TikTok in-app browser", { currentTouch: { inAppBrowser: true, inAppSource: "TikTok" as const } }, "TikTok", "Social"],
  ["google.com referrer", { currentTouch: { referrer: "https://www.google.com/search?q=shop" } }, "Google", "Organic"],
  ["youtube.com referrer", { currentTouch: { referrer: "https://m.youtube.com/watch?v=video" } }, "YouTube", "Referral"],
  ["unknown external referrer", { currentTouch: { referrer: "https://news.example.org/story" } }, "Other website", "Referral"],
  ["fully direct visit", { currentTouch: { landingPage: "https://shop.example.com/" } }, "Direct", "Direct"],
  ["visit with UTM parameters", { currentTouch: { siteSource: "ig", utmMedium: "paid_social", utmCampaign: "winter", utmContent: "carousel-1", utmTerm: "prospecting", utmId: "campaign-42", utmPlacement: "feed" } }, "Instagram", "paid_social"],
] as const;

for (const [label, input, expectedSource, expectedMedium] of cases) {
  const result = normalizeOrderSource(input, { now: 1_800_000_000_000 });
  assert.equal(result.source, expectedSource, `${label}: source`);
  assert.equal(result.medium, expectedMedium, `${label}: medium`);
}

const fbclid = normalizeOrderSource(cases[0][1]);
assert.equal(normalizeOrderSource(cases[0][1]).facebookPaidEligible, true);
assert.equal(normalizeOrderSource(cases[0][1]).medium, "Facebook");
assert.equal(fbclid.campaign, null);
assert.equal(normalizeOrderSource(cases[10][1]).campaign, "winter");
assert.equal(normalizeOrderSource(cases[10][1]).campaignId, "campaign-42");
assert.equal(normalizeOrderSource(cases[10][1]).adSet, "prospecting");
assert.equal(normalizeOrderSource(cases[10][1]).ad, "carousel-1");
assert.equal(normalizeOrderSource(cases[10][1]).placement, "feed");

const returning = normalizeOrderSource({ currentTouch: { landingPage: "https://shop.example.com/checkout" }, lastNonDirectTouch: { clickIdType: "ttclid", clickIdValue: "tt.saved", capturedAt: 1_799_000_000_000 } }, { now: 1_800_000_000_000 });
assert.equal(returning.source, "TikTok");
assert.equal(returning.medium, "Paid");

assert.equal(normalizeOrderSource({ currentTouch: {} }, { userAgent: "Mozilla/5.0 FBAN/FB4A FBAV/400.0 FB_IAB/MESSENGER" }).source, "Facebook");
assert.equal(normalizeOrderSource({ currentTouch: {} }, { userAgent: "Mozilla/5.0 Instagram 320.0.0.0" }).source, "Instagram");
assert.equal(normalizeOrderSource({ currentTouch: {} }, { userAgent: "Mozilla/5.0 musical_ly_2026 TikTok Bytedance" }).source, "TikTok");
assert.equal(displayOrderSourceMedium(fbclid, false), "Facebook");
assert.equal(displayOrderSourceMedium(fbclid, true), "Paid");
assert.equal(displayOrderSourceMedium(undefined, false), "Unknown");
const columns = orderSourceColumns(normalizeOrderSource(cases[10][1]));
assert.deepEqual(columns, { source: "Instagram", medium: "paid_social", campaign: "winter", adContent: "carousel-1", placement: "feed", clickIdType: null });
assert.equal(orderSourceFromStored({ source: null }, fbclid)?.source, "Facebook", "legacy JSON remains a fallback before backfill");
assert.equal(orderSourceFromStored({ source: "Google", medium: "Paid", campaign: null }, fbclid)?.source, "Google", "columns take precedence after backfill");
assert.ok(orderNameSearchTokens("Mohiuddin Shanto").includes("n:hiu"), "name middle trigrams are indexed");
assert.equal(orderPhoneLastFourToken("+880 1712-345678"), "p:5678");
assert.ok(orderSearchTokens("Mohiuddin Shanto", "01712345678").includes("p:5678"));

console.log(`Passed ${cases.length + 6} order source normalization cases.`);
