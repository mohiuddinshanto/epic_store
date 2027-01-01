Epic Store Admin: Mobile and Desktop Work Order

Instructions for Claude Code · 1 January 2027

How to use this

Give this whole document to Claude Code and say:

Read this work order. Do Phase 0 only, then wait for my approval.

Approve one phase at a time.

Test environment

Fill this in before starting. If either value is empty, do not run anything that reads or writes a database. Ask first.

Test site: [URL]
Test database: [name]
Strict rules
Do only the tasks written here. No extra features, redesigns, refactors, renames or package upgrades. Phase 7 is the only approved redesign, limited to what it lists.
If you notice another problem, write it under "Found, not changed" in your report. Do not fix it.
Do not remove or change any existing feature, page, API or data unless a task below says so.
All admin UI text is in English only.
Work on a new git branch. Make one commit per task.
Never touch the production database store_db. Use only the test site and test database.
No database schema change or migration without asking first. Explain what changes and why, then wait.
Never send real courier orders, payments, SMS or emails while testing. Use sandbox or mocks. If neither is possible, ask.
The code is the source of truth. If anything is unclear, or the code differs from this document, stop and ask. Do not guess.
Phase 0: Inspect and plan (no code changes)
Read the admin panel, global styles, related API routes and permission checks.
Run the existing build, type check, lint and tests. Record what already fails.
For every task below, list the files you will change and the risk.
List which roles can currently read or change each saved credential, in the UI and through the API (including backups and any settings endpoint).
Check whether a Hold order status exists. If not, propose a definition and any schema change, then wait. This blocks only the Hold card and tab, not the other work.
Wait for approval.
Phase 1: Protect credentials
Only Admin can view or edit Courier, Email (SMTP), Payments and Storage credentials. Enforce this in both the UI and the API.
APIs never return saved secrets to the browser. Saving a blank or masked field keeps the old value.
Order Manager keeps any other delivery access it has now, such as shipping charges.
Order Manager can still send orders to courier. The server uses the saved credentials.

Done when: an Order Manager or Product Manager calling the credential APIs directly is refused, and sandbox courier sending still works.

Phase 2: Mobile navigation
Bottom bar: Home | Orders | + Add | Products | More. "+ Add" opens the add product screen.
Move Design into More. "Design" means Homepage Settings, Hero Banner and Menu Builder.
Add Reports, Categories, Media Library and Coupons to More.
Show only the buttons the logged-in role is allowed to use, both in the bottom bar and in More.

Done when: every desktop page the role can access is also reachable on mobile.

Phase 3: Orders on mobile
Each order card shows customer name, phone, total, status and order source (Facebook, TikTok, Google, YouTube and so on). If the source is not recorded, show "Unknown".
Card buttons: Call, WhatsApp, Confirm, Send to Courier. Show each only when it is valid for that order and role.
Send to Courier asks for confirmation. If more than one courier is enabled, the user chooses one in the confirmation step.
The server must refuse a second courier send for the same order, including simultaneous requests. Disabling the button is not enough.
If a courier request times out or the result is unknown, do not retry automatically. Show that it needs checking.
Replace the status dropdown with scrollable status tabs that show counts.
In Courier means sent to a courier and not yet Delivered, Returned or Cancelled. Calculate it from existing data.
Hide Kanban on mobile only.
Add Call and WhatsApp buttons to Incomplete Checkouts.

Done when: a pending order can be confirmed and sent to courier (sandbox) from the card, the tab counts update, and a repeated send is refused by the server.

Phase 4: Quick Add product
One screen: photo, name, price, stock, then Publish. Everything else stays optional under "More details".
Allow taking a photo with the phone camera or choosing from the gallery.
Compress images before they are stored.
Editing existing products and variable products must keep working.
If the system requires another field, such as category, ask before choosing a default.

Done when: a simple product can be published from one screen and appears correctly in the store.

Phase 5: Overview
Top section: Today's and Yesterday's, each showing order count and sales amount, using Asia/Dhaka time.
Separate all-time section: Total Orders, Pending, Confirmed, Hold, In Courier, Delivered, Returned, Cancelled, Incomplete, Paid, COD Outstanding, Products.
Remove the other summary cards from Overview only. Keep charts, alerts, reports and their data.
All-time cards ignore the date filter. Cards and the lists they open both exclude archived orders.
Two columns on mobile.
Tapping an order card opens the matching filtered list. Products opens the product list.

Done when: every card count matches the count in the list it opens, and amounts match the orders in that list. Do not load the whole order history into the browser to calculate them.

Phase 6: Settings pages
Move courier settings to a Courier page and SMTP to an Email page. Saved values must stay unchanged. Both are Admin only.
Move password change to My Account, available to every staff member for their own password.
Add Courier, Email and My Account to both the sidebar and More, according to role.
Keep the "Facebook traffic paid" option in Marketing only, using the same stored value.
Keep the Save button fixed at the bottom on mobile, above the bottom bar.

Done when: saved values are unchanged after the move, every role can change its own password, and Phase 1 restrictions still hold.

Phase 7: Touch, readability and desktop layout

The goal is a clean, organised and easy admin. Phases 3 to 6 must also work well on desktop. Mobile-only items, such as the bottom bar and hiding Kanban, do not apply to desktop.

Do one page at a time, one commit per page.

Mobile
Buttons and tap targets at least 44px.
Inputs at least 16px text.
No sideways page scrolling. Status tabs may scroll inside their own row.
The bottom bar never covers content or Save buttons.
Desktop
All pages: one consistent style for headings, spacing, cards, tables, forms and buttons. Main action at the top right.
Sidebar: highlight the current page, open its group, show tooltips when collapsed and remember the collapsed choice.
Orders: status tabs with counts, filters in one row, a fixed table header and an always visible action column. Show bulk actions only when orders are selected. Move secondary details into the order popup so the table fits at 1366px.
Product form: two columns. Name, description, images and variations on the left. Price, stock, status and category on the right. Publish stays visible while scrolling.
Overview: cards in an even grid, then charts, then alerts.
Settings: group related fields into titled sections, keep forms at a readable width and keep Save visible.
Empty, loading and error states: each list says what is happening and what to do next.

Done when: Overview, Orders, Products and Settings work at 1366px and 1920px with no sideways page scrolling, and every earlier action is still available unless this document moves or removes it.

Later: new order notifications

Do not start this with the phases above. First send a separate plan covering service worker, permission prompt, database changes and iPhone limitations.

Verify after every phase (Phases 1 to 7)
[ ] Build, type check and lint run. No new errors compared with Phase 0.
[ ] Existing tests pass. Add tests for permissions and order actions.
[ ] Checked at 360px, 390px, 768px, 1366px and 1920px widths.
[ ] Checked as Admin, Order Manager and Product Manager.
[ ] Light and dark mode both readable.
[ ] Login, order list, order details, product edit and settings save still work.
[ ] git diff reviewed: no unrelated file or line changed.
Report after every phase
What changed, with file names.
Each check: Pass, Fail or Not verified, with the command output or screenshot as proof.
Found, not changed.
How to undo this phase.

Never report Pass for something you did not actually run or see. After the report, stop and wait for approval.