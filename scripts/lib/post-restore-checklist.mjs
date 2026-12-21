import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

// Generates a secret-free post-restore checklist file with discovered callback URLs and manual follow-ups.

export async function generatePostRestoreChecklist({
  backupDir = resolve("backups"),
  database,
  sourceBaseUrl,
  destinationBaseUrl,
  discoveredCallbacks = [],
  sessionsInvalidated = true,
  vapidChanged = false,
  urlRewriteSummary = null,
  reencryptSummary = null,
}) {
  const dir = join(resolve(backupDir), "post-restore-checklists");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = join(dir, `post-restore-${database}-${stamp}.md`);

  const lines = [
    `# Post-Restore Checklist (${database})`,
    "",
    `- Generated at: ${new Date().toISOString()}`,
    `- Source base URL: ${sourceBaseUrl || "(not specified)"}`,
    `- Destination base URL: ${destinationBaseUrl || "(not specified)"}`,
    `- Sessions invalidated: ${sessionsInvalidated ? "Yes — all administrators and customers must sign in again" : "No"}`,
  ];

  if (vapidChanged) {
    lines.push("- **Warning (Push notifications):** VAPID keys changed or were not confirmed identical; existing browser push subscriptions may stop receiving notifications until users resubscribe.");
  } else {
    lines.push("- **Reminder (Push notifications):** If `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` differ from the source server, existing push subscriptions will stop working until users resubscribe.");
  }

  if (urlRewriteSummary) {
    lines.push(`- URL rewrite summary: ${urlRewriteSummary.totalRowsChanged} row(s) changed, ${urlRewriteSummary.totalReplacements} replacement(s), ${urlRewriteSummary.skippedExternal} external URL(s) untouched.`);
  }
  if (reencryptSummary) {
    lines.push(`- Secrets re-encrypted: ${reencryptSummary.totalSecretsReencrypted} value(s) (no plaintext values recorded).`);
  }

  lines.push("", "## Payment Gateway Callback URLs (update in each provider dashboard)");
  if (discoveredCallbacks.length) {
    for (const cb of discoveredCallbacks) {
      lines.push(`- [ ] **${cb.provider}** \`${cb.field}\`: ${cb.url}`);
    }
  } else {
    lines.push("- [ ] Verify bKash callback / webhook URLs in the bKash Merchant Portal.");
    lines.push("- [ ] Verify Nagad callback URLs in the Nagad Merchant Portal.");
    lines.push("- [ ] Verify SSLCommerz IPN / success / fail / cancel URLs in the SSLCommerz dashboard.");
  }

  lines.push(
    "",
    "## Domain, Tracking & Infrastructure Verification",
    "- [ ] Update **Meta (Facebook)** domain verification and allowed Events Manager domains if the domain changed.",
    "- [ ] Update **TikTok** domain verification / Events API allowed domain if the domain changed.",
    "- [ ] Verify **Google Search Console** property and resubmit sitemap if the domain changed.",
    "- [ ] Confirm **DNS**, **HTTPS / TLS certificate**, and reverse proxy (`FRONTEND_URL`, `INTERNAL_API_URL`) point to the new server.",
    "- [ ] Confirm product images, category images, hero banners, and checkout flow return HTTP 200 on the new domain.",
    "- [ ] Sign in as Administrator and verify order search, dashboard overview, and payment/SMTP settings.",
    ""
  );

  await writeFile(outPath, lines.join("\n"), { encoding: "utf8", mode: 0o600 });
  return outPath;
}
