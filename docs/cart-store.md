# Dawn Cart State Store (`assets/cart-store.js`)

## Overview

`assets/cart-store.js` provides a dependency-free, vanilla JavaScript cart state store (`createCartStore`) acting as the single source of truth for Dawn 16.2.0. It separates confirmed Shopify cart state from derived optimistic state, serializes all cart write mutations through a single FIFO queue, debounces per-line quantity edits, reconciles errors/partial inventory updates, coordinates checkout flushing, and synchronizes cart invalidations across browser tabs.

## Theme Integration Architecture

| File | Role |
| :--- | :--- |
| [`assets/cart-store.js`](../assets/cart-store.js) | Core store factory (`createCartStore`), state reducer, FIFO queue, per-line debounce, rollback/reconciliation, and cross-tab sync. |
| [`assets/cart-store-init.js`](../assets/cart-store-init.js) | Browser singleton bootstrap (`window.CartStore`) hydrated from `#cart-store-initial-state` in `layout/theme.liquid`. |
| [`assets/cart-store-dawn-adapter.js`](../assets/cart-store-dawn-adapter.js) | Bridges confirmed/error states to Dawn's `PUB_SUB_EVENTS`, updates `#cart-icon-bubble` optimistically, sets drawer pending attributes, and renders remote cross-tab sections. |
| [`assets/product-form.js`](../assets/product-form.js) | Delegates PDP, featured product, and quick-add submissions to `CartStore.add()`. |
| [`assets/cart.js`](../assets/cart.js) | Routes `CartItems`, `CartRemoveButton`, `CartNote`, and checkout `waitForQuantitySave()` through `CartStore.change()`, `remove()`, `update()`, and `flush()`. |
| [`assets/cart-notification.js`](../assets/cart-notification.js) | Reads confirmed `CartStore` state in `dispatchCartViewEvent()` to avoid redundant `/cart.json` fetches. |
| [`assets/global.js`](../assets/global.js) | Routes `BulkAdd.updateCart()` (`QuickAddBulk`, `QuickOrderList`) through `CartStore.update()`. |
| [`assets/standard-actions-override.js`](../assets/standard-actions-override.js) | Reconciles external Shopify StandardActions updates via `CartStore.syncFromServer()`. |

## Confirmed vs. Optimistic State Lifecycle

1. **Hydration:** `layout/theme.liquid` embeds minimal non-sensitive cart fields (`item_count`, `total_price`, `currency`, `items`) into `#cart-store-initial-state`, avoiding an initial `GET /cart.js` request.
2. **Optimistic Update:** Every `add()`, `change()`, `remove()`, or `update()` immediately recomputes `optimisticState` from `serverState + pendingMutations + debouncedChanges` and notifies subscribers (`status: 'optimistic'`).
3. **Serialized FIFO Queue & Debounce:** Quantity edits debounce for `300ms` per logical line key in `CartStore` (not stacked with DOM-level debounces). All writes (`add`, `change`, `remove`, `update`) execute sequentially in a single FIFO queue (`max 1` write in flight).
4. **Atomic Reconciliation:** On confirmation, `inFlightMutation` is cleared and the completed mutation is removed *before* notifying subscribers (`status: 'confirmed'`, `isPending: false` when idle), preventing double-counting.
5. **Rollback & Partial Inventory:** On HTTP 422/429/500, network failure, or invalid JSON, the failed mutation is removed, optimistic state rolls back (preserving newer independent pending mutations), a friendly error message is exposed (preserving Shopify 422 messages), and `syncFromServer()` reconciles any partial server updates.
6. **Checkout Integration:** `CartItems.waitForQuantitySave()` flushes all pending debounced edits and awaits the FIFO queue via `CartStore.flush()`. Checkout proceeds only when `flushResult.ok` is `true`.

## Cross-Tab Synchronization & Section Rendering

- Confirmed mutations broadcast `{ type: 'CART_INVALIDATED', tabId, timestamp, seq }` via `BroadcastChannel('dawn-cart-sync')` with a `localStorage` `storage`-event fallback.
- Receiving tabs defer incoming invalidations while local mutations are pending or while the tab is hidden (`visibilitychange`), and skip DOM rendering when `hasCartChanged()` is `false`.
- Bundled `sections` (capped at `5`) are reused directly; `null`/missing sections recover via a read-only `fetchReadOnlySections()` call without repeating the cart mutation.

## Known Limitations

- Per-tab FIFO queues serialize writes within a single tab, not across separate browser tabs; simultaneous multi-tab writes converge via `GET /cart.js` invalidation.
- Accelerated checkout buttons (Shop Pay, Apple Pay, PayPal) managed by Shopify's external payment scripts cannot be intercepted by theme `submit` listeners.

## Running Automated Tests

```bash
node --test tests/cart-store.test.js tests/cart-store-dawn-adapter.test.js tests/cart-store-regression.test.js tests/cart-store-phase4.test.js
```
