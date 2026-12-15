# Overview and checkout manual checks

## Checkout availability

- Place an order for an active, in-stock simple product with stock tracking on: succeeds and decrements stock by the requested quantity.
- Place an order for an active product with stock tracking off and a stored stock value of zero: succeeds; the stock field is not enforced when tracking is disabled.
- Place an order for a tracked product with insufficient stock: checkout is rejected with the product name and an out-of-stock message; stock is unchanged.
- Place an order for an inactive product: checkout is rejected with the product name and inactive reason.
- Place an order with a removed product ID: checkout identifies the stale product, removes it from the cart, and keeps the remaining cart.
- Place an order with an active variable product and an active in-stock variation: succeeds and decrements variation stock.
- Place an order with no variation selected for a variable product: checkout asks the customer to choose an option.
- Place an order for a simple product without variants: succeeds without a variation ID.
- Add the same product/variation twice: quantities are combined server-side; stock validation checks the combined quantity once.

## Overview list dialog

- Open a selected-date card: dialog defaults to the selected Asia/Dhaka date and its totals match the list.
- Open an all-time card: dialog defaults to All dates and the aggregate totals match the list.
- Check Today, Yesterday, Last 7 days, Custom range, and Selected date filters.
- Change status or mark an order paid: the dialog list and Overview card values refresh; an order no longer matching the filter disappears.
- Close with the X button, backdrop, and Escape: dialog closes and focus returns to the card; the page scroll position and selected date remain unchanged.
- Verify keyboard Tab and Shift+Tab stay inside the dialog and the page behind it does not scroll.
- Check at narrow mobile widths; the dialog fills the screen and its order table scrolls inside the dialog.
