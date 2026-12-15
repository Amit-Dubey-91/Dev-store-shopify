'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCartStore } = require('../assets/cart-store.js');

function makeCart(items = [], extra = {}) {
  const item_count = items.reduce((s, i) => s + i.quantity, 0);
  const total_price = items.reduce((s, i) => s + (i.price || 0) * i.quantity, 0);
  return {
    token: 'tok-p4',
    note: null,
    item_count,
    total_price,
    original_total_price: total_price,
    total_discount: 0,
    currency: 'USD',
    items,
    ...extra,
  };
}

function makeLine(key, variantId, quantity, price = 1000) {
  return {
    key,
    id: variantId,
    variant_id: variantId,
    quantity,
    price,
    final_price: price,
    line_price: price * quantity,
    final_line_price: price * quantity,
    properties: {},
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

test('Phase 4: Final subscriber settlement notification has isPending: false and friendly network errors', async (t) => {
  let serverCart = makeCart([]);
  let failNext = false;

  const store = createCartStore({
    initialCart: serverCart,
    BroadcastChannel: null,
    fetch: async (url, init) => {
      if (url.endsWith('/cart/add.js')) {
        if (failNext) {
          throw new TypeError('Failed to fetch');
        }
        const body = JSON.parse(init.body);
        serverCart = makeCart([makeLine(`${body.id}:k`, body.id, body.quantity)]);
        return jsonResponse({ key: `${body.id}:k`, id: body.id });
      }
      return jsonResponse(serverCart);
    },
  });
  t.after(() => store.destroy());

  const notifications = [];
  store.subscribe((state, meta) => {
    notifications.push({
      optimistic: state.cart.item_count,
      confirmed: state.serverCart.item_count,
      isPending: state.isPending,
      pendingCount: state.pendingCount,
      status: meta.status,
      error: state.error?.message || null,
    });
  });

  await store.add({ id: 101, quantity: 1 });
  assert.deepEqual(notifications, [
    { optimistic: 1, confirmed: 0, isPending: true, pendingCount: 1, status: 'optimistic', error: null },
    { optimistic: 1, confirmed: 1, isPending: false, pendingCount: 0, status: 'confirmed', error: null },
  ]);

  // Friendly network error message instead of raw "Failed to fetch"
  failNext = true;
  notifications.length = 0;
  await assert.rejects(() => store.add({ id: 202, quantity: 1 }), /Failed to fetch/);
  const errNote = notifications.find((n) => n.status === 'error');
  assert.equal(errNote.isPending, false);
  assert.equal(errNote.error, 'Unable to update your cart. Please try again.');
});

test('Phase 4: Bulk updates and cart notes share the single FIFO queue with add/change/remove', async (t) => {
  let serverCart = makeCart([makeLine('101:k', 101, 1)]);
  let activeWrites = 0;
  let maxConcurrent = 0;
  const order = [];

  const store = createCartStore({
    initialCart: serverCart,
    BroadcastChannel: null,
    fetch: async (url, init) => {
      if (url.endsWith('/cart/change.js') || url.endsWith('/cart/update.js')) {
        activeWrites += 1;
        maxConcurrent = Math.max(maxConcurrent, activeWrites);
        await new Promise((r) => setTimeout(r, 10));
        const body = JSON.parse(init.body);
        if (url.endsWith('/cart/change.js')) {
          order.push(`change:${body.quantity}`);
          serverCart = makeCart([makeLine('101:k', 101, body.quantity)], { note: serverCart.note });
        } else if (body.note !== undefined) {
          order.push(`note:${body.note}`);
          serverCart = makeCart(serverCart.items, { note: body.note });
        } else if (body.updates) {
          order.push(`bulk:${body.updates['101:k']}`);
          serverCart = makeCart([makeLine('101:k', 101, body.updates['101:k'])], { note: serverCart.note });
        }
        activeWrites -= 1;
        return jsonResponse(serverCart);
      }
      return jsonResponse(serverCart);
    },
  });
  t.after(() => store.destroy());

  const p1 = store.change({ key: '101:k', quantity: 2, immediate: true });
  const p2 = store.update({ note: 'Leave at door', source: 'cart-note' });
  const p3 = store.update({ updates: { '101:k': 5 }, source: 'bulk-add' });

  await Promise.all([p1, p2, p3]);
  assert.equal(maxConcurrent, 1);
  assert.deepEqual(order, ['change:2', 'note:Leave at door', 'bulk:5']);
  assert.equal(store.getState().serverCart.item_count, 5);
  assert.equal(store.getState().serverCart.note, 'Leave at door');
});


test('Regression: Blocked /cart/change.js rolls back quantity, line subtotal, and estimated total, preserves error after reconciliation, and uses friendly message', async (t) => {
  const initialLine = makeLine('101:k', 101, 1, 25000);
  const serverCart = makeCart([initialLine]);
  let failChange = true;

  const store = createCartStore({
    initialCart: serverCart,
    BroadcastChannel: null,
    fetch: async (url, init) => {
      if (url.endsWith('/cart/change.js')) {
        if (failChange) {
          throw new TypeError('Failed to fetch');
        }
        const body = JSON.parse(init.body);
        return jsonResponse(makeCart([makeLine('101:k', 101, body.quantity, 25000)]));
      }
      if (url.endsWith('/cart.js')) {
        return jsonResponse(serverCart);
      }
      throw new Error('Unexpected URL ' + url);
    },
  });
  t.after(() => store.destroy());

  const seenTotals = [];
  const seenStatuses = [];
  store.subscribe((state, meta) => {
    seenTotals.push(state.cart.total_price);
    seenStatuses.push(meta.status);
  });

  // Optimistic 1 -> 2 ($250 -> $500)
  const changePromise = store.change({ key: '101:k', quantity: 2, immediate: true });
  assert.equal(store.getState().cart.items[0].quantity, 2);
  assert.equal(store.getState().cart.total_price, 50000);

  let caughtError = null;
  try {
    await changePromise;
  } catch (err) {
    caughtError = err;
  }

  assert.ok(caughtError);
  assert.equal(caughtError.userMessage, 'Unable to update your cart. Please try again.');

  // After reconciliation, quantities & totals are rolled back AND error is preserved (not wiped by syncFromServer)
  const settled = store.getState();
  assert.equal(settled.cart.items[0].quantity, 1);
  assert.equal(settled.cart.items[0].final_line_price, 25000);
  assert.equal(settled.cart.total_price, 25000);
  assert.equal(settled.serverCart.total_price, 25000);
  assert.equal(settled.isPending, false);
  assert.equal(settled.pendingCount, 0);
  assert.equal(settled.error.message, 'Unable to update your cart. Please try again.');
  assert.deepEqual(seenTotals, [50000, 25000, 25000]);
  assert.deepEqual(seenStatuses, ['optimistic', 'error', 'confirmed']);

  // Checkout flush reports failure while error is active
  const flushFail = await store.flush();
  assert.equal(flushFail.ok, false);
  assert.equal(flushFail.error.message, 'Unable to update your cart. Please try again.');

  // Subsequent successful mutation clears obsolete error
  failChange = false;
  await store.change({ key: '101:k', quantity: 2, immediate: true });
  assert.equal(store.getState().error, null);
  assert.equal(store.getState().cart.total_price, 50000);
});
