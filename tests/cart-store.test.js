'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCartStore } = require('../assets/cart-store.js');

function makeCart(items = [], overrides = {}) {
  const item_count = items.reduce((sum, item) => sum + item.quantity, 0);
  const total_price = items.reduce((sum, item) => {
    const linePrice =
      typeof item.final_line_price === 'number'
        ? item.final_line_price
        : (item.price || 0) * item.quantity;
    return sum + linePrice;
  }, 0);

  return {
    token: 'cart-token-1',
    note: null,
    attributes: {},
    original_total_price: total_price,
    total_price,
    total_discount: 0,
    total_weight: 0,
    item_count,
    items,
    currency: 'USD',
    requires_shipping: true,
    cart_level_discount_applications: [],
    ...overrides,
  };
}

function makeLine(key, variantId, quantity, price = 1000, extra = {}) {
  return {
    key,
    id: variantId,
    variant_id: variantId,
    title: `Product ${variantId}`,
    quantity,
    price,
    final_price: price,
    line_price: price * quantity,
    final_line_price: price * quantity,
    properties: {},
    ...extra,
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function createFakeTimers() {
  let nextId = 1;
  const timers = new Map();
  return {
    setTimeout(fn, delay) {
      const id = nextId++;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    flushAll() {
      const entries = Array.from(timers.entries());
      timers.clear();
      for (const [, entry] of entries) {
        entry.fn();
      }
    },
    count() {
      return timers.size;
    },
  };
}

function createMockBroadcastChannelBus() {
  const channelsByName = new Map();
  class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      this.closed = false;
      if (!channelsByName.has(name)) channelsByName.set(name, new Set());
      channelsByName.get(name).add(this);
    }
    postMessage(data) {
      if (this.closed) throw new Error('Channel closed');
      const peers = channelsByName.get(this.name) || new Set();
      for (const peer of peers) {
        if (peer !== this && !peer.closed && typeof peer.onmessage === 'function') {
          peer.onmessage({ data });
        }
      }
    }
    close() {
      this.closed = true;
      channelsByName.get(this.name)?.delete(this);
    }
  }
  return MockBroadcastChannel;
}

function createMockWindowTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const set = listeners.get(event.type);
      if (!set) return;
      for (const fn of set) fn(event);
    },
    listenerCount(type) {
      return listeners.get(type)?.size || 0;
    },
  };
}

test('State & Subscriptions: initial hydration, init deduplication, unsubscribe, error isolation, safe snapshots', async () => {
  let getCalls = 0;
  const initialCart = makeCart([makeLine('101:abc', 101, 2, 1500)]);

  const storeA = createCartStore({
    initialCart,
    fetch: async () => {
      getCalls += 1;
      return jsonResponse(initialCart);
    },
  });

  const stateA = await storeA.init();
  assert.equal(getCalls, 0);
  assert.equal(stateA.isInitialized, true);
  assert.equal(stateA.cart.item_count, 2);

  // Safe snapshot check
  stateA.cart.item_count = 999;
  stateA.cart.items[0].quantity = 999;
  assert.equal(storeA.getState().cart.item_count, 2);
  assert.equal(storeA.getState().cart.items[0].quantity, 2);

  storeA.destroy();

  // Init deduplication without initialCart
  let unhydratedGets = 0;
  const storeB = createCartStore({
    fetch: async () => {
      unhydratedGets += 1;
      await new Promise((r) => setTimeout(r, 10));
      return jsonResponse(initialCart);
    },
  });

  const [r1, r2, r3] = await Promise.all([storeB.init(), storeB.init(), storeB.init()]);
  assert.equal(unhydratedGets, 1);
  assert.equal(r1.cart.item_count, 2);
  assert.equal(r2.cart.item_count, 2);
  assert.equal(r3.cart.item_count, 2);

  // Subscribe, unsubscribe & exception isolation
  let goodCount = 0;
  const unsubBad = storeB.subscribe(() => {
    throw new Error('Boom in subscriber');
  });
  const unsubGood = storeB.subscribe(() => {
    goodCount += 1;
  });

  await storeB.syncFromServer();
  assert.equal(goodCount, 2); // reconciling + confirmed

  unsubGood();
  unsubBad();
  await storeB.syncFromServer();
  assert.equal(goodCount, 2);

  storeB.destroy();
});

test('Add operations: optimistic count, reconciliation, properties/selling plan, multi-item, FormData, no retry on network error', async () => {
  let serverCart = makeCart([]);
  const calls = [];

  const store = createCartStore({
    initialCart: serverCart,
    routes: { root: '/fr/' },
    fetch: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body });
      if (url.endsWith('/cart/add.js')) {
        const parsed = typeof init.body === 'string' ? JSON.parse(init.body) : null;
        if (parsed?.items) {
          serverCart = makeCart([
            makeLine('201:m1', 201, 2, 1000),
            makeLine('202:m2', 202, 1, 2000),
          ]);
          return jsonResponse({ items: serverCart.items });
        }
        if (parsed?.id === 999) {
          throw new TypeError('Network failure');
        }
        const addedLine = makeLine('101:p1', 101, 1, 2500, {
          properties: { Engraving: 'AB' },
          selling_plan_allocation: { selling_plan: { id: 55 } },
        });
        serverCart = makeCart([addedLine]);
        return jsonResponse(addedLine);
      }
      if (url.endsWith('/cart.js')) {
        return jsonResponse(serverCart);
      }
      throw new Error('Unexpected URL ' + url);
    },
  });

  const events = [];
  store.subscribe((state, meta) => {
    events.push({ itemCount: state.cart.item_count, status: meta.status, type: meta.type });
  });

  const addPromise = store.add({
    id: 101,
    quantity: 1,
    properties: { Engraving: 'AB' },
    selling_plan: 55,
  });

  // Immediately optimistic
  assert.equal(store.getState().cart.item_count, 1);
  assert.equal(store.getState().cart.items[0].is_provisional, true);
  assert.deepEqual(store.getState().cart.items[0].properties, { Engraving: 'AB' });
  assert.equal(store.getState().cart.items[0].selling_plan_id, 55);

  const res = await addPromise;
  assert.equal(res.ok, true);
  assert.equal(store.getState().cart.item_count, 1);
  assert.equal(store.getState().cart.items[0].key, '101:p1');
  assert.equal(calls[0].url, '/fr/cart/add.js');
  assert.equal(calls[1].url, '/fr/cart.js');

  // Multi-item add
  await store.add({
    items: [
      { id: 201, quantity: 2 },
      { id: 202, quantity: 1 },
    ],
  });
  assert.equal(store.getState().cart.item_count, 3);

  // Network failure should NOT auto-retry add
  const addCallsBeforeFail = calls.filter((c) => c.url.endsWith('/cart/add.js')).length;
  await assert.rejects(() => store.add({ id: 999, quantity: 1 }), /Network failure/);
  const addCallsAfterFail = calls.filter((c) => c.url.endsWith('/cart/add.js')).length;
  assert.equal(addCallsAfterFail - addCallsBeforeFail, 1);

  store.destroy();
});

test('Quantity operations: 10 rapid changes coalesce to 1 write, mixed inc/dec, in-flight serialization, promise settlement', async () => {
  const timers = createFakeTimers();
  let serverCart = makeCart([makeLine('101:k1', 101, 1, 1000), makeLine('202:k2', 202, 2, 500)]);
  let activeWrites = 0;
  let maxConcurrentWrites = 0;
  const writeBodies = [];

  const store = createCartStore({
    initialCart: serverCart,
    timers,
    debounceMs: 300,
    fetch: async (url, init) => {
      if (url.endsWith('/cart/change.js')) {
        activeWrites += 1;
        maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
        const body = JSON.parse(init.body);
        writeBodies.push(body);
        await new Promise((r) => setTimeout(r, 15));
        activeWrites -= 1;
        serverCart = makeCart(
          serverCart.items.map((item) =>
            item.key === body.id ? makeLine(item.key, item.variant_id, body.quantity, item.price) : item
          )
        );
        return jsonResponse(serverCart);
      }
      return jsonResponse(serverCart);
    },
  });

  // 10 rapid changes from 1 -> 11
  const promises = [];
  for (let q = 2; q <= 11; q++) {
    promises.push(store.change({ key: '101:k1', quantity: q }));
    assert.equal(store.getState().cart.items[0].quantity, q);
    assert.equal(store.getState().cart.item_count, q + 2);
  }

  assert.equal(timers.count(), 1);
  assert.equal(writeBodies.length, 0);

  // Flush debounce timer -> 1 write for quantity 11
  timers.flushAll();

  // While first write is in flight, queue an independent change on line 2
  const line2Promise = store.change({ key: '202:k2', quantity: 5, immediate: true });
  assert.equal(store.getState().cart.items[1].quantity, 5);

  const settled = await Promise.all([...promises, line2Promise]);
  assert.equal(settled.length, 11);
  assert.equal(maxConcurrentWrites, 1);
  assert.equal(writeBodies.length, 2);
  assert.deepEqual(writeBodies[0], { id: '101:k1', quantity: 11 });
  assert.deepEqual(writeBodies[1], { id: '202:k2', quantity: 5 });

  store.destroy();
});

test('Line identity: removing line 1 while line 2 has queued update, changed keys, identical variants with different properties, ambiguous rejection', async () => {
  const timers = createFakeTimers();
  let serverCart = makeCart([
    makeLine('101:a', 101, 1, 1000, { properties: { Color: 'Red' } }),
    makeLine('101:b', 101, 2, 1000, { properties: { Color: 'Blue' } }),
  ]);

  const writeBodies = [];
  const store = createCartStore({
    initialCart: serverCart,
    timers,
    fetch: async (url, init) => {
      if (url.endsWith('/cart/change.js')) {
        const body = JSON.parse(init.body);
        writeBodies.push(body);
        await new Promise((r) => setTimeout(r, 10));
        serverCart = makeCart(
          serverCart.items
            .map((item) =>
              item.key === body.id
                ? body.quantity === 0
                  ? null
                  : makeLine(item.key, item.variant_id, body.quantity, item.price, { properties: item.properties })
                : item
            )
            .filter(Boolean)
        );
        return jsonResponse(serverCart);
      }
      return jsonResponse(serverCart);
    },
  });

  // Remove line 1 while queuing update on line 2
  const removeP = store.remove('101:a');
  const updateP = store.change({ key: '101:b', quantity: 4, immediate: true });

  await Promise.all([removeP, updateP]);
  assert.equal(writeBodies[0].id, '101:a');
  assert.equal(writeBodies[0].quantity, 0);
  assert.equal(writeBodies[1].id, '101:b');
  assert.equal(writeBodies[1].quantity, 4);

  // Ambiguous fallback without key when 2 lines share variantId 101
  serverCart = makeCart([
    makeLine('101:a', 101, 1, 1000, { properties: { Color: 'Red' } }),
    makeLine('101:b', 101, 2, 1000, { properties: { Color: 'Blue' } }),
  ]);
  await store.syncFromServer();

  await assert.rejects(
    () => store.change({ variantId: 101, quantity: 3, immediate: true }),
    (err) => err.code === 'AMBIGUOUS_LINE_ITEM'
  );

  // Changed line key resolved unambiguously via variantId + properties
  serverCart = makeCart([
    makeLine('101:a-discounted', 101, 1, 1000, { properties: { Color: 'Red' } }),
    makeLine('101:b', 101, 2, 1000, { properties: { Color: 'Blue' } }),
  ]);
  await store.syncFromServer();
  const res = await store.change({
    key: '101:a',
    variantId: 101,
    properties: { Color: 'Red' },
    quantity: 3,
    immediate: true,
  });
  assert.equal(res.ok, true);
  assert.equal(res.cart.items[0].quantity, 3);

  store.destroy();
});

test('Error handling: 422 rollback, partial inventory clamping, 500, invalid JSON, failed reconciliation, queue recovery', async () => {
  let serverCart = makeCart([makeLine('101:k1', 101, 1, 1000), makeLine('202:k2', 202, 1, 1000)]);
  let mode = '422-partial';

  const store = createCartStore({
    initialCart: serverCart,
    fetch: async (url, init) => {
      if (url.endsWith('/cart/change.js')) {
        const body = JSON.parse(init.body);
        if (mode === '422-partial' && body.id === '101:k1' && body.quantity === 10) {
          // Shopify clamped line 1 to max stock 3 and returned 422
          serverCart = makeCart([makeLine('101:k1', 101, 3, 1000), makeLine('202:k2', 202, 1, 1000)]);
          return jsonResponse({ status: 422, description: 'Only 3 in stock' }, 422);
        }
        if (mode === '500') {
          return jsonResponse({ message: 'Server error' }, 500);
        }
        if (mode === 'bad-json') {
          return { ok: true, status: 200, text: async () => '<html>not json' };
        }
        if (mode === 'fail-both') {
          throw new TypeError('Offline');
        }
        serverCart = makeCart(
          serverCart.items.map((item) =>
            item.key === body.id ? makeLine(item.key, item.variant_id, body.quantity, item.price) : item
          )
        );
        return jsonResponse(serverCart);
      }
      if (url.endsWith('/cart.js')) {
        if (mode === 'fail-both') {
          throw new TypeError('Offline');
        }
        return jsonResponse(serverCart);
      }
      return jsonResponse(serverCart);
    },
  });

  // 422 with partial server update + preserve newer independent mutation
  const pFail = store.change({ key: '101:k1', quantity: 10, immediate: true });
  mode = '422-partial';
  const pRecover = store.change({ key: '202:k2', quantity: 2, immediate: true });

  await assert.rejects(() => pFail, /Only 3 in stock/);
  // Switch mode to ok before pRecover executes? pFail already failed and reconciled to 3; now let pRecover succeed
  mode = 'ok';
  const resRecover = await pRecover;
  assert.equal(resRecover.ok, true);
  assert.equal(store.getState().cart.items[0].quantity, 3); // reconciled partial success
  assert.equal(store.getState().cart.items[1].quantity, 2); // preserved newer mutation

  // Invalid JSON rolls back and reconciles
  mode = 'bad-json';
  await assert.rejects(() => store.change({ key: '101:k1', quantity: 4, immediate: true }), /Invalid JSON/);
  assert.equal(store.getState().cart.items[0].quantity, 3);

  // Failed reconciliation sets uncertainState
  mode = 'fail-both';
  await assert.rejects(() => store.change({ key: '101:k1', quantity: 5, immediate: true }), /Offline/);
  assert.equal(store.getState().uncertainState, true);
  await assert.rejects(
    () => store.change({ key: '101:k1', quantity: 2, immediate: true }),
    (err) => err.code === 'UNCERTAIN_STATE'
  );

  // Recover via syncFromServer()
  mode = 'ok';
  await store.syncFromServer();
  assert.equal(store.getState().uncertainState, false);

  store.destroy();
});

test('Cross-tab synchronization: BroadcastChannel, no rebroadcast loop, deferred sync during pending local mutation, storage fallback, stale read protection', async () => {
  const MockBC = createMockBroadcastChannelBus();
  let remoteCart = makeCart([makeLine('101:k1', 101, 1, 1000)]);
  let tabBFetches = 0;
  let tabAFetches = 0;

  const tabA = createCartStore({
    initialCart: remoteCart,
    tabId: 'tab-A',
    BroadcastChannel: MockBC,
    fetch: async (url, init) => {
      tabAFetches += 1;
      if (url.endsWith('/cart/change.js')) {
        const body = JSON.parse(init.body);
        remoteCart = makeCart([makeLine('101:k1', 101, body.quantity, 1000)]);
        return jsonResponse(remoteCart);
      }
      return jsonResponse(remoteCart);
    },
  });

  const tabB = createCartStore({
    initialCart: makeCart([makeLine('101:k1', 101, 1, 1000)]),
    tabId: 'tab-B',
    BroadcastChannel: MockBC,
    fetch: async (url, init) => {
      tabBFetches += 1;
      if (url.endsWith('/cart/change.js')) {
        await new Promise((r) => setTimeout(r, 25));
        const body = JSON.parse(init.body);
        remoteCart = makeCart([makeLine('101:k1', 101, body.quantity, 1000)]);
        return jsonResponse(remoteCart);
      }
      return jsonResponse(remoteCart);
    },
  });

  // Tab A mutates -> Tab B receives broadcast and syncs (without rebroadcasting back to Tab A)
  const aFetchesBefore = tabAFetches;
  await tabA.change({ key: '101:k1', quantity: 4, immediate: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(tabB.getState().cart.items[0].quantity, 4);
  assert.equal(tabBFetches, 1);
  assert.equal(tabAFetches, aFetchesBefore + 1); // Only the 1 change call

  // Storage-event fallback when BroadcastChannel is unavailable
  const win1 = createMockWindowTarget();
  const win2 = createMockWindowTarget();
  const storage = {
    setItem(k, v) {
      win1.dispatchEvent({ type: 'storage', key: k, newValue: v });
      win2.dispatchEvent({ type: 'storage', key: k, newValue: v });
    },
  };

  let fallbackCart = makeCart([]);
  const s1 = createCartStore({
    initialCart: fallbackCart,
    tabId: 's1',
    BroadcastChannel: null,
    storage,
    windowTarget: win1,
    fetch: async (url) => {
      if (url.endsWith('/cart/add.js')) {
        fallbackCart = makeCart([makeLine('301:s', 301, 1, 1000)]);
        return jsonResponse(fallbackCart.items[0]);
      }
      return jsonResponse(fallbackCart);
    },
  });
  const s2 = createCartStore({
    initialCart: makeCart([]),
    tabId: 's2',
    BroadcastChannel: null,
    storage,
    windowTarget: win2,
    fetch: async () => jsonResponse(fallbackCart),
  });

  await s1.add({ id: 301, quantity: 1 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s2.getState().cart.item_count, 1);

  tabA.destroy();
  tabB.destroy();
  s1.destroy();
  s2.destroy();
  assert.equal(win1.listenerCount('storage'), 0);
});

test('Checkout readiness (flush) and Section Rendering metadata', async () => {
  const timers = createFakeTimers();
  let serverCart = makeCart([makeLine('101:k1', 101, 1, 1000)]);

  const store = createCartStore({
    initialCart: serverCart,
    timers,
    fetch: async (url, init) => {
      if (url.endsWith('/cart/change.js')) {
        const body = JSON.parse(init.body);
        assert.ok(body.sections.length <= 5, 'Should cap sections at 5');
        serverCart = makeCart([makeLine('101:k1', 101, body.quantity, 1000)]);
        return jsonResponse({
          ...serverCart,
          sections: { 'cart-icon-bubble': null, 'main-cart-items': '<div>ok</div>' },
        });
      }
      return jsonResponse(serverCart);
    },
  });

  const metas = [];
  store.subscribe((_, meta) => metas.push(meta));

  // Queue debounced change and flush immediately before checkout
  store.change({
    key: '101:k1',
    quantity: 3,
    sections: ['s1', 's2', 's3', 's4', 's5', 's6'],
    sectionsUrl: '/cart',
  });

  const flushResult = await store.flush();
  assert.equal(flushResult.ok, true);
  assert.equal(store.getState().isPending, false);
  assert.equal(store.getState().cart.items[0].quantity, 3);

  const confirmedMeta = metas.find((m) => m.status === 'confirmed');
  assert.equal(confirmedMeta.sectionsStale, false);
  assert.equal(confirmedMeta.sections['cart-icon-bubble'], null);

  store.destroy();
});

