'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCartStore } = require('../assets/cart-store.js');
const { createCartStoreDawnAdapter } = require('../assets/cart-store-dawn-adapter.js');

function makeCart(items = []) {
  const item_count = items.reduce((s, i) => s + i.quantity, 0);
  const total_price = items.reduce((s, i) => s + (i.price || 0) * i.quantity, 0);
  return {
    token: 'tok-1',
    item_count,
    total_price,
    original_total_price: total_price,
    total_discount: 0,
    currency: 'USD',
    items,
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

test('Regression 1, 2, 5, 8, 9: Single add on empty and existing cart never double-counts and emits 1 confirmed event + 1 GET', async (t) => {
  let serverCart = makeCart([]);
  let getCalls = 0;
  let postAddCalls = 0;

  const store = createCartStore({
    initialCart: serverCart,
    BroadcastChannel: null,
    fetch: async (url, init) => {
      if (url.endsWith('/cart/add.js')) {
        postAddCalls += 1;
        const body = JSON.parse(init.body);
        const existing = serverCart.items.find((i) => i.variant_id === body.id);
        if (existing) {
          existing.quantity += body.quantity;
        } else {
          serverCart = makeCart([...serverCart.items, makeLine(`${body.id}:k`, body.id, body.quantity)]);
        }
        return jsonResponse({
          key: `${body.id}:k`,
          id: body.id,
          sections: { 'cart-icon-bubble': '<div>ok</div>', 'cart-drawer': '<div>ok</div>' },
        });
      }
      if (url.endsWith('/cart.js')) {
        getCalls += 1;
        return jsonResponse(serverCart);
      }
      throw new Error('Unexpected URL ' + url);
    },
  });

  const published = [];
  const adapter = createCartStoreDawnAdapter({
    store,
    document: null,
    window: { routes: { cart_url: '/cart' }, location: { pathname: '/' } },
    publish: (name, data) => published.push({ name, data }),
    subscribe: () => () => {},
    events: { cartUpdate: 'cart-update', cartError: 'cart-error' },
  });

  t.after(() => {
    adapter.destroy();
    store.destroy();
  });

  const transitions = [];
  store.subscribe((state, meta) => {
    transitions.push({
      optimistic: state.cart.item_count,
      confirmed: state.serverCart.item_count,
      pendingCount: state.pendingCount,
      status: meta.status,
    });
  });

  // 1. Empty cart -> single add(1)
  await store.add({ id: 101, quantity: 1 });
  assert.deepEqual(transitions, [
    { optimistic: 1, confirmed: 0, pendingCount: 1, status: 'optimistic' },
    { optimistic: 1, confirmed: 1, pendingCount: 0, status: 'confirmed' },
  ]);
  assert.equal(postAddCalls, 1);
  assert.equal(getCalls, 1);
  assert.equal(published.length, 1);

  // 2. Existing cart (1) -> single add(1) -> must never exceed 2
  transitions.length = 0;
  await store.add({ id: 202, quantity: 1 });
  assert.deepEqual(transitions, [
    { optimistic: 2, confirmed: 1, pendingCount: 1, status: 'optimistic' },
    { optimistic: 2, confirmed: 2, pendingCount: 0, status: 'confirmed' },
  ]);
  assert.equal(postAddCalls, 2);
  assert.equal(getCalls, 2);
  assert.equal(published.length, 2);
});

test('Regression 3, 4: Multiple queued additions preserve newer pending mutations during atomic reconciliation', async (t) => {
  let serverCart = makeCart([]);
  const store = createCartStore({
    initialCart: serverCart,
    BroadcastChannel: null,
    fetch: async (url, init) => {
      if (url.endsWith('/cart/add.js')) {
        await new Promise((r) => setTimeout(r, 10));
        const body = JSON.parse(init.body);
        serverCart = makeCart([...serverCart.items, makeLine(`${body.id}:k`, body.id, body.quantity)]);
        return jsonResponse({ key: `${body.id}:k`, id: body.id });
      }
      return jsonResponse(serverCart);
    },
  });
  t.after(() => store.destroy());

  const observedCounts = [];
  store.subscribe((state) => observedCounts.push(state.cart.item_count));

  const p1 = store.add({ id: 101, quantity: 1 });
  const p2 = store.add({ id: 202, quantity: 1 });

  await Promise.all([p1, p2]);
  assert.deepEqual(observedCounts, [1, 2, 2, 2]);
  assert.equal(store.getState().pendingCount, 0);
  assert.equal(store.getState().serverCart.item_count, 2);
});

test('Regression 10, 11: Idle visibilitychange and unchanged sync do not trigger redundant GETs, renders, or cartUpdate events', async (t) => {
  const docListeners = new Map();
  const mockDoc = {
    visibilityState: 'visible',
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    getElementById: () => null,
    querySelector: () => null,
  };

  const serverCart = makeCart([makeLine('101:k', 101, 1)]);
  let storeGetCalls = 0;
  let adapterSectionCalls = 0;

  const store = createCartStore({
    initialCart: serverCart,
    BroadcastChannel: null,
    documentTarget: mockDoc,
    fetch: async () => {
      storeGetCalls += 1;
      return jsonResponse(serverCart);
    },
  });

  const published = [];
  const adapter = createCartStoreDawnAdapter({
    store,
    document: mockDoc,
    window: { routes: { cart_url: '/cart' }, location: { pathname: '/' } },
    fetch: async () => {
      adapterSectionCalls += 1;
      return jsonResponse({});
    },
    publish: (name, data) => published.push({ name, data }),
    subscribe: () => () => {},
    events: { cartUpdate: 'cart-update', cartError: 'cart-error' },
  });

  t.after(() => {
    adapter.destroy();
    store.destroy();
  });

  // Simulate switching tabs / DevTools focus while idle (no cross-tab invalidation)
  for (const fn of docListeners.get('visibilitychange') || []) fn();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(storeGetCalls, 0);
  assert.equal(adapterSectionCalls, 0);
  assert.equal(published.length, 0);

  // Explicit sync with unchanged cart -> does NOT trigger adapter section render or cartUpdate
  await store.syncFromServer({ source: 'cross-tab' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(storeGetCalls, 1);
  assert.equal(adapterSectionCalls, 0);
  assert.equal(published.length, 0);
});

test('Regression 13, 14: Valid bundled sections avoid fallback; missing/null sections recover via read-only GET without repeating add', async (t) => {
  let addCalls = 0;
  let sectionFallbackCalls = 0;
  let serverCart = makeCart([]);

  const store = createCartStore({
    initialCart: serverCart,
    BroadcastChannel: null,
    fetch: async (url, init) => {
      if (url.endsWith('/cart/add.js')) {
        addCalls += 1;
        const body = JSON.parse(init.body);
        serverCart = makeCart([makeLine(`${body.id}:k`, body.id, 1)]);
        const sections =
          body.id === 101
            ? { 'cart-icon-bubble': '<div>1</div>', 'cart-drawer': '<div>drawer</div>' }
            : { 'cart-icon-bubble': null, 'cart-drawer': '<div>drawer</div>' };
        return jsonResponse({ key: `${body.id}:k`, id: body.id, sections });
      }
      return jsonResponse(serverCart);
    },
  });

  const adapter = createCartStoreDawnAdapter({
    store,
    document: null,
    window: { routes: { cart_url: '/cart' }, location: { pathname: '/' } },
    fetch: async () => {
      sectionFallbackCalls += 1;
      return jsonResponse({ 'cart-icon-bubble': '<div>recovered</div>', 'cart-drawer': '<div>drawer</div>' });
    },
    publish: () => {},
    subscribe: () => () => {},
    events: { cartUpdate: 'cart-update', cartError: 'cart-error' },
  });

  t.after(() => {
    adapter.destroy();
    store.destroy();
  });

  // Valid bundled sections -> no fallback needed
  const res1 = await store.add({ id: 101, quantity: 1, sections: ['cart-icon-bubble', 'cart-drawer'] });
  const required = ['cart-icon-bubble', 'cart-drawer'];
  const missing1 = !res1.sections || required.some((id) => res1.sections[id] == null);
  assert.equal(missing1, false);
  assert.equal(sectionFallbackCalls, 0);

  // Null bundled section -> read-only recovery, addCalls only increments once
  const res2 = await store.add({ id: 202, quantity: 1, sections: ['cart-icon-bubble', 'cart-drawer'] });
  const missing2 = !res2.sections || required.some((id) => res2.sections[id] == null);
  assert.equal(missing2, true);
  const recovered = await adapter.fetchReadOnlySections(required, '/');
  assert.equal(recovered['cart-icon-bubble'], '<div>recovered</div>');
  assert.equal(sectionFallbackCalls, 1);
  assert.equal(addCalls, 2);
});

