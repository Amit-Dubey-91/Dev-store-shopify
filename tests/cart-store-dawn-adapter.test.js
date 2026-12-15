'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCartStore } = require('../assets/cart-store.js');
const { createCartStoreDawnAdapter } = require('../assets/cart-store-dawn-adapter.js');

function createMockDocument() {
  const elements = new Map();

  function makeEl(tagName, id = '') {
    const el = {
      tagName: tagName.toUpperCase(),
      id,
      className: '',
      textContent: '',
      attributes: new Map(),
      children: [],
      parentNode: null,
      classList: {
        _set: new Set(),
        add(...cls) {
          cls.forEach((c) => this._set.add(c));
        },
        remove(...cls) {
          cls.forEach((c) => this._set.delete(c));
        },
        toggle(c, force) {
          if (force === undefined) {
            this._set.has(c) ? this._set.delete(c) : this._set.add(c);
          } else if (force) {
            this._set.add(c);
          } else {
            this._set.delete(c);
          }
        },
        contains(c) {
          return this._set.has(c);
        },
      },
      setAttribute(k, v) {
        this.attributes.set(k, String(v));
      },
      getAttribute(k) {
        return this.attributes.get(k) ?? null;
      },
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      prepend(child) {
        child.parentNode = this;
        this.children.unshift(child);
        return child;
      },
      remove() {
        if (this.parentNode) {
          this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
          this.parentNode = null;
        }
      },
      querySelector(selector) {
        if (selector === '.cart-count-bubble') {
          return this.children.find((c) => c.className.includes('cart-count-bubble')) || null;
        }
        if (selector === 'span[aria-hidden="true"]') {
          return this.children.find((c) => c.tagName === 'SPAN' && c.getAttribute('aria-hidden') === 'true') || null;
        }
        if (selector === '.visually-hidden') {
          return this.children.find((c) => c.className.includes('visually-hidden')) || null;
        }
        return null;
      },
    };
    return el;
  }

  const bubble = makeEl('a', 'cart-icon-bubble');
  elements.set('cart-icon-bubble', bubble);

  return {
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => elements.get(id) || null,
    querySelector: () => null,
    bubble,
  };
}

function makeCart(itemCount, items = []) {
  return {
    token: 't1',
    item_count: itemCount,
    total_price: itemCount * 1000,
    original_total_price: itemCount * 1000,
    total_discount: 0,
    currency: 'USD',
    items,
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

test('DawnAdapter: optimistic header count, >= 100 rule, rollback on 422, and no duplicate Dawn pubsub events', async (t) => {
  const doc = createMockDocument();
  let serverCart = makeCart(0, []);
  let mode = 'ok';

  const store = createCartStore({
    initialCart: serverCart,
    BroadcastChannel: null,
    fetch: async (url) => {
      if (url.endsWith('/cart/add.js')) {
        if (mode === '422') {
          return jsonResponse({ status: 422, description: 'Sold out' }, 422);
        }
        const line = { key: '101:k', id: 101, variant_id: 101, quantity: 1, price: 1000, final_price: 1000 };
        serverCart = makeCart(1, [line]);
        return jsonResponse({ ...line, sections: { 'cart-icon-bubble': '<div>1</div>' } });
      }
      return jsonResponse(serverCart);
    },
  });

  const published = [];
  const events = { cartUpdate: 'cart-update', cartError: 'cart-error' };

  const adapter = createCartStoreDawnAdapter({
    store,
    document: doc,
    window: { routes: { cart_url: '/cart' }, location: { pathname: '/' } },
    fetch: async () => jsonResponse({}),
    publish: (name, data) => {
      published.push({ name, data });
    },
    subscribe: () => () => {},
    events,
  });

  t.after(() => {
    adapter.destroy();
    store.destroy();
  });

  // Optimistic add -> bubble immediately shows 1, no Dawn cartUpdate yet
  const addPromise = store.add({ id: 101, quantity: 1 });
  assert.equal(doc.bubble.querySelector('.cart-count-bubble').querySelector('span[aria-hidden="true"]').textContent, '1');
  assert.equal(published.length, 0);

  const res = await addPromise;
  assert.equal(res.key, '101:k');
  assert.equal(res.id, 101);
  assert.equal(published.length, 1);
  assert.equal(published[0].name, 'cart-update');

  // 422 failure -> optimistic count increments to 2 then rolls back to 1 and publishes cartError
  mode = '422';
  const failPromise = store.add({ id: 202, quantity: 1 });
  assert.equal(doc.bubble.querySelector('.cart-count-bubble').querySelector('span[aria-hidden="true"]').textContent, '2');
  await assert.rejects(() => failPromise, /Sold out/);
  assert.equal(doc.bubble.querySelector('.cart-count-bubble').querySelector('span[aria-hidden="true"]').textContent, '1');
  assert.ok(published.some((e) => e.name === 'cart-error'));

  // >= 100 rule hides visible numeric span while keeping .cart-count-bubble
  adapter.updateHeaderCartCount(105);
  const badge105 = doc.bubble.querySelector('.cart-count-bubble');
  assert.ok(badge105);
  assert.equal(badge105.querySelector('span[aria-hidden="true"]'), null);
  assert.equal(badge105.querySelector('.visually-hidden').textContent, '105');

  // 0 removes .cart-count-bubble
  adapter.updateHeaderCartCount(0);
  assert.equal(doc.bubble.querySelector('.cart-count-bubble'), null);
});

test('DawnAdapter: cart-note updates skip Dawn cartUpdate publication and fetchReadOnlySections drops stale reads', async (t) => {
  const doc = createMockDocument();
  let serverCart = makeCart(1, [{ key: '1:a', id: 1, variant_id: 1, quantity: 1, price: 1000 }]);

  const store = createCartStore({
    initialCart: serverCart,
    BroadcastChannel: null,
    fetch: async (url, init) => {
      if (url.endsWith('/cart/update.js')) {
        const body = JSON.parse(init.body);
        serverCart = { ...serverCart, note: body.note };
        return jsonResponse(serverCart);
      }
      return jsonResponse(serverCart);
    },
  });

  const published = [];
  const adapter = createCartStoreDawnAdapter({
    store,
    document: doc,
    window: { routes: { cart_url: '/cart' }, location: { pathname: '/' } },
    fetch: async (url) => {
      if (url.includes('slow')) {
        await new Promise((r) => setTimeout(r, 30));
        return jsonResponse({ slow: 'stale' });
      }
      return jsonResponse({ fast: 'fresh' });
    },
    publish: (name, data) => published.push({ name, data }),
    subscribe: () => () => {},
    events: { cartUpdate: 'cart-update', cartError: 'cart-error' },
  });

  t.after(() => {
    adapter.destroy();
    store.destroy();
  });

  await store.update({ note: 'Gift wrap please', source: 'cart-note' });
  assert.equal(store.getState().serverCart.note, 'Gift wrap please');
  assert.equal(published.length, 0);

  // Stale read protection on fetchReadOnlySections
  const slowP = adapter.fetchReadOnlySections(['slow'], '/');
  const fastP = adapter.fetchReadOnlySections(['fast'], '/');
  const [slowRes, fastRes] = await Promise.all([slowP, fastP]);
  assert.equal(slowRes, null);
  assert.deepEqual(fastRes, { fast: 'fresh' });
});
