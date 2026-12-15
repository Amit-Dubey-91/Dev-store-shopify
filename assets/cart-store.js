(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    var api = factory();
    root.createCartStore = api.createCartStore;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DEFAULT_DEBOUNCE_MS = 300;
  var DEFAULT_MAX_SECTIONS = 5;
  var DEFAULT_CHANNEL_NAME = 'dawn-cart-sync';
  var DEFAULT_STORAGE_KEY = 'dawn:cart-sync';

  function createEmptyCart() {
    return {
      token: null, note: null, attributes: {}, original_total_price: 0, total_price: 0,
      total_discount: 0, total_weight: 0, item_count: 0, items: [], currency: null,
      requires_shipping: false, cart_level_discount_applications: [],
    };
  }

  function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(deepClone);
    var copy = {}, keys = Object.keys(value);
    for (var i = 0; i < keys.length; i++) copy[keys[i]] = deepClone(value[keys[i]]);
    return copy;
  }

  function isValidCartObject(cart) {
    return Boolean(cart) && typeof cart === 'object' && Array.isArray(cart.items) && typeof cart.item_count === 'number';
  }

  function normalizeProperties(props) {
    if (!props || typeof props !== 'object') return {};
    var normalized = {};
    var keys = Object.keys(props).sort();
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var val = props[k];
      if (val !== undefined && val !== null && val !== '') {
        normalized[k] = String(val);
      }
    }
    return normalized;
  }

  function propertiesEqual(a, b) {
    var normA = normalizeProperties(a);
    var normB = normalizeProperties(b);
    var keysA = Object.keys(normA);
    var keysB = Object.keys(normB);
    if (keysA.length !== keysB.length) return false;
    for (var i = 0; i < keysA.length; i++) {
      var key = keysA[i];
      if (normA[key] !== normB[key]) return false;
    }
    return true;
  }

  function getLineSellingPlanId(line) {
    if (!line || typeof line !== 'object') return null;
    if (line.selling_plan_allocation && line.selling_plan_allocation.selling_plan) {
      return line.selling_plan_allocation.selling_plan.id || null;
    }
    return line.selling_plan_id || line.selling_plan || null;
  }

  function generateTabId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'tab-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);
  }

  function normalizeRootUrl(rootUrl) {
    return !rootUrl || typeof rootUrl !== 'string' ? '/' : rootUrl.endsWith('/') ? rootUrl : rootUrl + '/';
  }

  function isFormData(value) {
    return typeof FormData !== 'undefined' && value instanceof FormData;
  }

  function extractAddItemsFromPayload(payload) {
    if (isFormData(payload)) {
      var singleItem = { id: null, quantity: 1, properties: {}, selling_plan: null };
      var itemsMap = {};
      var hasIndexedItems = false;

      if (typeof payload.forEach === 'function') {
        payload.forEach(function (val, key) {
          var indexedMatch = key.match(/^items\[(\d+)\]\[(\w+)\](?:\[([^\]]+)\])?$/);
          if (indexedMatch) {
            hasIndexedItems = true;
            var idx = indexedMatch[1], field = indexedMatch[2], propName = indexedMatch[3];
            if (!itemsMap[idx]) itemsMap[idx] = { id: null, quantity: 1, properties: {}, selling_plan: null };
            if (field === 'id') itemsMap[idx].id = val;
            else if (field === 'quantity') itemsMap[idx].quantity = Math.max(1, parseInt(val, 10) || 1);
            else if (field === 'selling_plan') itemsMap[idx].selling_plan = val || null;
            else if (field === 'properties' && propName) itemsMap[idx].properties[propName] = typeof val === 'string' ? val : '[File]';
            return;
          }
          if (key === 'id') singleItem.id = val;
          else if (key === 'quantity') singleItem.quantity = Math.max(1, parseInt(val, 10) || 1);
          else if (key === 'selling_plan') singleItem.selling_plan = val || null;
          else {
            var propMatch = key.match(/^properties\[([^\]]+)\]$/);
            if (propMatch) singleItem.properties[propMatch[1]] = typeof val === 'string' ? val : '[File]';
          }
        });
      }

      if (hasIndexedItems) {
        return Object.keys(itemsMap)
          .sort(function (a, b) { return Number(a) - Number(b); })
          .map(function (k) { return itemsMap[k]; })
          .filter(function (item) { return item.id !== null && item.id !== ''; });
      }
      return singleItem.id !== null && singleItem.id !== '' ? [singleItem] : [];
    }

    if (payload && Array.isArray(payload.items)) {
      return payload.items.map(function (item) {
        return {
          id: item.id,
          quantity: Math.max(1, parseInt(item.quantity, 10) || 1),
          properties: item.properties ? Object.assign({}, item.properties) : {},
          selling_plan: item.selling_plan || null,
        };
      });
    }

    if (payload && payload.id !== undefined && payload.id !== null) {
      return [{
        id: payload.id,
        quantity: Math.max(1, parseInt(payload.quantity, 10) || 1),
        properties: payload.properties ? Object.assign({}, payload.properties) : {},
        selling_plan: payload.selling_plan || null,
      }];
    }
    return [];
  }

  function createCartStore(options) {
    var opts = options || {};

    var fetchFn =
      opts.fetch ||
      (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : null);

    var setTimeoutFn =
      opts.timers && opts.timers.setTimeout
        ? opts.timers.setTimeout
        : globalThis.setTimeout.bind(globalThis);
    var clearTimeoutFn =
      opts.timers && opts.timers.clearTimeout
        ? opts.timers.clearTimeout
        : globalThis.clearTimeout.bind(globalThis);

    var debounceMs = typeof opts.debounceMs === 'number' ? opts.debounceMs : DEFAULT_DEBOUNCE_MS;
    var maxSections = typeof opts.maxSections === 'number' ? opts.maxSections : DEFAULT_MAX_SECTIONS;
    var nowFn = opts.now || function () { return Date.now(); };
    var tabId = opts.tabId || generateTabId();
    var BroadcastChannelCtor = opts.BroadcastChannel !== undefined ? opts.BroadcastChannel : (typeof globalThis !== 'undefined' && typeof globalThis.BroadcastChannel === 'function' ? globalThis.BroadcastChannel : null);
    var storageObj = opts.storage !== undefined ? opts.storage : getDefaultStorage();
    var windowTarget = opts.windowTarget !== undefined ? opts.windowTarget : (typeof window !== 'undefined' ? window : null);
    var documentTarget = opts.documentTarget !== undefined ? opts.documentTarget : (typeof document !== 'undefined' ? document : null);
    var channelName = opts.channelName || DEFAULT_CHANNEL_NAME, storageKey = opts.storageKey || DEFAULT_STORAGE_KEY;

    var isInitialized = isValidCartObject(opts.initialCart);
    var srvState = isInitialized ? deepClone(opts.initialCart) : createEmptyCart();
    var isReconciling = false, uncertain = false, lastError = null, deferredSync = false, destroyed = false;
    var pending = [], inFlight = null, debounced = new Map(), tempKeyMap = new Map(), subscribers = new Set();
    var mutationSeq = 0, serverVersion = isInitialized ? 1 : 0, readSeq = 0, readCtrl = null, initPromise = null, queueTail = Promise.resolve(), syncPromise = null;
    var optState = deepClone(srvState);
    var channel = null, lastSyncSeqSeen = 0, storageListener = null, visibilityListener = null;

    function getDefaultStorage() {
      try { return typeof globalThis !== 'undefined' && globalThis.localStorage ? globalThis.localStorage : null; } catch (_) { return null; }
    }

    function resolveRoutes() {
      var injected = opts.routes || {};
      var shopifyRoot = injected.root || (typeof window !== 'undefined' && window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';
      var root = normalizeRootUrl(shopifyRoot);
      var globalRoutes = (typeof window !== 'undefined' && window.routes) || {};

      return {
        root: root,
        cart_url: injected.cart_url || globalRoutes.cart_url || root + 'cart',
        cart_add_url: injected.cart_add_url || globalRoutes.cart_add_url || root + 'cart/add.js',
        cart_change_url: injected.cart_change_url || globalRoutes.cart_change_url || root + 'cart/change.js',
        cart_update_url: injected.cart_update_url || globalRoutes.cart_update_url || root + 'cart/update.js',
      };
    }

    function ensureJsEndpoint(url) {
      if (!url) return url;
      if (url.endsWith('.js') || url.includes('.js?')) return url;
      return url + '.js';
    }

    function capSections(sections) {
      if (!sections) return [];
      var list = Array.isArray(sections) ? sections : String(sections).split(',');
      var cleaned = [];
      for (var i = 0; i < list.length && cleaned.length < maxSections; i++) {
        var item = String(list[i]).trim();
        if (item && cleaned.indexOf(item) === -1) {
          cleaned.push(item);
        }
      }
      return cleaned;
    }

    function nextMutationId() {
      mutationSeq += 1;
      return 'mut-' + mutationSeq;
    }

    function findLineInCart(cart, criteria) {
      var items = cart && Array.isArray(cart.items) ? cart.items : [];
      var targetKey = criteria.key;

      if (targetKey && tempKeyMap.has(targetKey)) {
        targetKey = tempKeyMap.get(targetKey);
      }

      if (targetKey) {
        for (var i = 0; i < items.length; i++) {
          if (items[i].key === targetKey) {
            return { line: items[i], index: i };
          }
        }
      }

      if (criteria.variantId !== undefined && criteria.variantId !== null) {
        var variantIdNum = Number(criteria.variantId);
        var matches = [];
        for (var j = 0; j < items.length; j++) {
          var item = items[j];
          if (Number(item.variant_id || item.id) !== variantIdNum) continue;
          if (criteria.properties !== undefined && !propertiesEqual(item.properties, criteria.properties)) continue;
          if (
            criteria.sellingPlan !== undefined &&
            String(getLineSellingPlanId(item) || '') !== String(criteria.sellingPlan || '')
          ) {
            continue;
          }
          matches.push({ line: item, index: j });
        }
        if (matches.length === 1) {
          return matches[0];
        }
        if (matches.length > 1) {
          return { ambiguous: true };
        }
      }

      return null;
    }

    function applyAddToDraftCart(draft, mutation) {
      var itemsToAdd = mutation.items || [];
      for (var i = 0; i < itemsToAdd.length; i++) {
        var entry = itemsToAdd[i], qty = Math.max(1, parseInt(entry.quantity, 10) || 1), vid = Number(entry.id);
        var match = findLineInCart(draft, { variantId: vid, properties: entry.properties || {}, sellingPlan: entry.selling_plan || null });
        if (match && match.line) {
          match.line.quantity += qty;
          if (typeof match.line.final_price === 'number') match.line.final_line_price = match.line.final_price * match.line.quantity;
          if (typeof match.line.price === 'number') match.line.line_price = match.line.price * match.line.quantity;
        } else {
          draft.items.push({
            key: '__temp_' + mutation.mutationId + '_' + i, id: vid, variant_id: vid, quantity: qty,
            properties: normalizeProperties(entry.properties), selling_plan_id: entry.selling_plan || null, is_provisional: true,
          });
        }
        draft.item_count += qty;
      }
    }

    function applyChangeToDraftCart(draft, mutation) {
      var match = findLineInCart(draft, { key: mutation.key, variantId: mutation.variantId, properties: mutation.properties, sellingPlan: mutation.sellingPlan });
      if (!match || match.ambiguous || !match.line) return;
      var line = match.line, nextQty = Math.max(0, parseInt(mutation.quantity, 10) || 0);
      draft.item_count = Math.max(0, draft.item_count + nextQty - line.quantity);
      if (nextQty === 0) draft.items.splice(match.index, 1);
      else {
        line.quantity = nextQty;
        if (typeof line.final_price === 'number') line.final_line_price = line.final_price * nextQty;
        if (typeof line.price === 'number') line.line_price = line.price * nextQty;
      }
    }

    function applyUpdateToDraftCart(draft, mutation) {
      if (mutation.note !== undefined) draft.note = mutation.note;
      if (mutation.attributes && typeof mutation.attributes === 'object') draft.attributes = Object.assign({}, draft.attributes || {}, mutation.attributes);
      if (mutation.updates && typeof mutation.updates === 'object') {
        var updateKeys = Object.keys(mutation.updates);
        for (var i = 0; i < updateKeys.length; i++) {
          var k = updateKeys[i], qty = Math.max(0, parseInt(mutation.updates[k], 10) || 0);
          var match = findLineInCart(draft, { key: k }) || (/^\d+$/.test(k) ? findLineInCart(draft, { variantId: Number(k) }) : null);
          if (match && match.line) {
            draft.item_count = Math.max(0, draft.item_count + qty - match.line.quantity);
            if (qty === 0) draft.items.splice(match.index, 1);
            else match.line.quantity = qty;
          }
        }
      }
    }

    function recalculateDraftTotals(draft) {
      var total = 0, hasAll = true, count = 0;
      for (var i = 0; i < draft.items.length; i++) {
        var it = draft.items[i];
        count += it.quantity;
        if (typeof it.final_line_price === 'number') total += it.final_line_price;
        else if (typeof it.line_price === 'number') total += it.line_price;
        else if (typeof it.price === 'number') total += it.price * it.quantity;
        else hasAll = false;
      }
      draft.item_count = count;
      if (hasAll) draft.total_price = draft.items.length === 0 ? 0 : total;
    }

    function recompute() {
      var draft = deepClone(srvState), all = pending.slice();
      debounced.forEach(function (e) { all.push(e.mutation); });
      all.sort(function (a, b) { return a.seq - b.seq; });
      for (var i = 0; i < all.length; i++) {
        var m = all[i];
        if (m.type === 'add') applyAddToDraftCart(draft, m);
        else if (m.type === 'change' || m.type === 'remove') applyChangeToDraftCart(draft, m);
        else if (m.type === 'update') applyUpdateToDraftCart(draft, m);
      }
      recalculateDraftTotals(draft);
      optState = draft;
    }

    function getState() {
      return {
        cart: deepClone(optState),
        serverCart: deepClone(srvState),
        isPending: hasPendingWork(),
        pendingCount: pending.length + debounced.size,
        error: lastError ? Object.assign({}, lastError) : null,
        isInitialized: isInitialized,
        isReconciling: isReconciling,
        uncertainState: uncertain,
      };
    }

    function notifySubscribers(meta) {
      if (!subscribers.size) return;
      var snapshot = getState();
      var eventMeta = Object.assign({
        mutationId: null, source: 'cart-store', type: 'state', status: 'updated',
        sections: null, sectionsStale: snapshot.isPending, serverVersion: serverVersion, error: snapshot.error,
      }, meta || {});

      var list = Array.from(subscribers);
      for (var i = 0; i < list.length; i++) {
        var isLast = i === list.length - 1;
        try {
          list[i](isLast ? snapshot : deepClone(snapshot), isLast ? eventMeta : deepClone(eventMeta));
        } catch (_) {}
      }
    }

    function subscribe(fn) {
      if (typeof fn !== 'function') {
        throw new TypeError('CartStore.subscribe expects a function');
      }
      subscribers.add(fn);
      return function unsubscribe() {
        subscribers.delete(fn);
      };
    }

    function availErr(requireFetch) {
      if (destroyed) return createStoreError('CartStore has been destroyed', 'STORE_DESTROYED');
      if (requireFetch && !fetchFn) return createStoreError('Fetch API is unavailable', 'FETCH_UNAVAILABLE');
      return null;
    }

    function makeErrRec(message, code, status, source, mutation, uncertain) {
      return {
        message: message,
        code: code || 'CART_ERROR',
        status: status || null,
        source: source || 'cart-store',
        mutationId: mutation.mutationId,
        type: mutation.type,
        lineKey: mutation.key || null,
        variantId: mutation.variantId || null,
        uncertainState: Boolean(uncertain),
      };
    }

    function emitOptimistic(mutation) {
      lastError = null;
      recompute();
      notifySubscribers({
        mutationId: mutation.mutationId,
        source: mutation.source,
        type: mutation.type,
        status: 'optimistic',
      });
    }

    function bindResolvers(promise, resolvers) {
      promise.then(
        function (result) {
          for (var i = 0; i < resolvers.length; i++) resolvers[i].resolve(result);
        },
        function (err) {
          for (var i = 0; i < resolvers.length; i++) resolvers[i].reject(err);
        }
      );
      return promise;
    }

    function assertApiOk(response, data, checkErrors, specialStatus, specialCode) {
      if (!response.ok || (data && data.status && data.status >= 400) || (checkErrors && data && data.errors)) {
        throw createStoreError(
          apiErrMsg(data, response.status),
          response.status === specialStatus ? specialCode : 'HTTP_ERROR',
          checkErrors ? { status: response.status, payload: data } : { status: response.status }
        );
      }
    }

    function commitConfirmedCart(mutation, cartData, returnedSections, eventType, extra) {
      dropPending(mutation.mutationId);
      inFlight = null;
      lastError = null;
      applyServerCart(cartData);

      var hasMore = hasQueued();
      notifySubscribers(Object.assign({
        mutationId: mutation.mutationId,
        source: mutation.source,
        type: eventType,
        status: 'confirmed',
        sections: returnedSections,
        sectionsStale: hasMore,
      }, extra || {}));
      broadcast();

      return Object.assign({
        ok: true,
        cart: getState().cart,
        serverCart: getState().serverCart,
        sections: returnedSections,
        sectionsStale: hasMore,
        mutationId: mutation.mutationId,
      }, extra || {});
    }

    function createStoreError(message, code, extra) {
      var err = new Error(message || 'Cart error');
      err.code = code || 'CART_ERROR';
      if (extra) {
        var keys = Object.keys(extra);
        for (var i = 0; i < keys.length; i++) {
          err[keys[i]] = extra[keys[i]];
        }
      }
      return err;
    }

    async function parseJsonSafe(response) {
      var text = await response.text();
      if (!text) return {};
      try {
        return JSON.parse(text);
      } catch (e) {
        throw createStoreError('Invalid JSON response from Shopify Cart API', 'INVALID_JSON', {
          status: response.status,
          cause: e,
        });
      }
    }

    function apiErrMsg(data, fallbackStatus) {
      if (data && typeof data === 'object') {
        return data.description || data.message || data.errors || ('Cart request failed (' + fallbackStatus + ')');
      }
      return 'Cart request failed (' + fallbackStatus + ')';
    }

    function hasCartChanged(prev, next) {
      if (!prev || !next || prev.token !== next.token || prev.item_count !== next.item_count ||
          prev.total_price !== next.total_price || (prev.note || null) !== (next.note || null)) return true;
      var pi = Array.isArray(prev.items) ? prev.items : [], ni = Array.isArray(next.items) ? next.items : [];
      if (pi.length !== ni.length) return true;
      for (var i = 0; i < pi.length; i++) {
        if (pi[i].key !== ni[i].key || pi[i].quantity !== ni[i].quantity || pi[i].final_line_price !== ni[i].final_line_price) return true;
      }
      return false;
    }

    function userErrMsg(error) {
      var fb = opts.networkErrorMessage || (typeof window !== 'undefined' && window.cartStrings && window.cartStrings.error) || 'Unable to update your cart. Please try again.';
      if (!error) return fb;
      if (error.code === 'INVENTORY_OR_VALIDATION' || error.status === 422) return error.message || fb;
      if (error.name === 'TypeError' || error.code === 'FETCH_UNAVAILABLE' || (error.status && error.status >= 500) ||
          (typeof error.message === 'string' && /failed to fetch|networkerror|load failed/i.test(error.message))) return fb;
      return error.message || fb;
    }

    function applyServerCart(nextCart, meta) {
      srvState = deepClone(nextCart);
      isInitialized = true;
      uncertain = false;
      serverVersion += 1;
      recompute();
      if (meta) {
        notifySubscribers(meta);
      }
    }

    function broadcast() {
      var msg = { type: 'CART_INVALIDATED', tabId: tabId, timestamp: nowFn(), seq: ++lastSyncSeqSeen };
      if (channel) {
        try { channel.postMessage(msg); return; } catch (_) {}
      }
      if (storageObj && typeof storageObj.setItem === 'function') {
        try { storageObj.setItem(storageKey, JSON.stringify(msg)); } catch (_) {}
      }
    }

    function handleIncomingSyncMessage(raw) {
      if (destroyed || !raw || typeof raw !== 'object' || raw.type !== 'CART_INVALIDATED' || raw.tabId === tabId) return;
      if (hasPendingWork() || (documentTarget && documentTarget.visibilityState === 'hidden')) {
        deferredSync = true;
        return;
      }
      triggerRemoteSync();
    }

    function hasPendingWork() {
      return pending.length > 0 || debounced.size > 0 || inFlight !== null;
    }

    function hasQueued() {
      return pending.length > 0 || debounced.size > 0;
    }

    function triggerRemoteSync() {
      if (destroyed) return;
      if (syncPromise) {
        deferredSync = true;
        return syncPromise;
      }

      syncPromise = syncFromServer({ fromCrossTab: true })
        .catch(function () {})
        .finally(function () {
          syncPromise = null;
          if (deferredSync && !hasPendingWork() && !destroyed) {
            deferredSync = false;
            triggerRemoteSync();
          }
        });
      return syncPromise;
    }

    function initCrossTabSync() {
      var channelReady = false;
      if (BroadcastChannelCtor) {
        try {
          channel = new BroadcastChannelCtor(channelName);
          channel.onmessage = function (e) { handleIncomingSyncMessage(e && e.data); };
          channelReady = true;
        } catch (_) { channel = null; }
      }
      if (!channelReady && windowTarget && typeof windowTarget.addEventListener === 'function') {
        storageListener = function (e) {
          if (!e || e.key !== storageKey || !e.newValue) return;
          try { handleIncomingSyncMessage(JSON.parse(e.newValue)); } catch (_) {}
        };
        windowTarget.addEventListener('storage', storageListener);
      }
      if (documentTarget && typeof documentTarget.addEventListener === 'function') {
        visibilityListener = function () {
          if (documentTarget.visibilityState !== 'visible') return;
          if (hasPendingWork()) deferredSync = true;
          else if (deferredSync) { deferredSync = false; triggerRemoteSync(); }
        };
        documentTarget.addEventListener('visibilitychange', visibilityListener);
      }
    }

    async function syncFromServer(syncOpts) {
      var unavailErr = availErr(true);
      if (unavailErr) throw unavailErr;

      var optionsObj = syncOpts || {}, currentReadSeq = ++readSeq;
      if (readCtrl && typeof readCtrl.abort === 'function') {
        try { readCtrl.abort(); } catch (_) {}
      }
      var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      readCtrl = controller;

      var url = ensureJsEndpoint(resolveRoutes().cart_url);
      var syncSource = optionsObj.source || (optionsObj.fromCrossTab ? 'cross-tab' : 'cart-store');
      isReconciling = true;
      if (!optionsObj.silent) notifySubscribers({ source: syncSource, type: 'sync', status: 'reconciling' });

      try {
        var fetchOptions = { method: 'GET', cache: 'no-store', headers: { Accept: 'application/json' } };
        if (controller) fetchOptions.signal = controller.signal;
        var response = await fetchFn(url, fetchOptions);
        var data = await parseJsonSafe(response);
        assertApiOk(response, data, false, 429, 'RATE_LIMITED');
        if (!isValidCartObject(data)) throw createStoreError('Malformed cart payload received from server', 'MALFORMED_CART');

        if (currentReadSeq !== readSeq) {
          isReconciling = false;
          return optionsObj.raw ? null : getState();
        }
        if (optionsObj.raw) { isReconciling = false; return data; }

        var changed = !isInitialized || hasCartChanged(srvState, data);
        if (!optionsObj.preserveError) lastError = null;
        isReconciling = false;
        if (changed) {
          applyServerCart(data, { source: syncSource, type: 'sync', status: 'confirmed', changed: true });
        } else {
          srvState = deepClone(data);
          isInitialized = true;
          uncertain = false;
          recompute();
          notifySubscribers({ source: syncSource, type: 'sync', status: 'confirmed', changed: false });
        }
        if (optionsObj.broadcastIfChanged && changed) broadcast();
        return getState();
      } catch (err) {
        if (err && err.name === 'AbortError') return getState();
        isReconciling = false;
        if (currentReadSeq === readSeq) {
          lastError = {
            message: err.message || 'Failed to sync cart', code: err.code || 'SYNC_ERROR',
            status: err.status || null, source: optionsObj.source || 'cart-store', type: 'sync', uncertainState: uncertain,
          };
          notifySubscribers({ source: lastError.source, type: 'sync', status: 'error', error: Object.assign({}, lastError) });
        }
        throw err;
      } finally {
        if (readCtrl === controller) readCtrl = null;
      }
    }

    function init() {
      if (isInitialized) return Promise.resolve(getState());
      if (!initPromise) {
        initPromise = syncFromServer({ source: 'init', silent: true }).finally(function () { initPromise = null; });
      }
      return initPromise;
    }

    function dropPending(mutationId) {
      pending = pending.filter(function (m) {
        return m.mutationId !== mutationId;
      });
    }

    function mapConfirmedAddKeys(mutation, addResponse, reconciledCart) {
      if (!addResponse || !reconciledCart || !Array.isArray(reconciledCart.items)) return;
      var addedLines = Array.isArray(addResponse.items) ? addResponse.items : addResponse.key ? [addResponse] : [];
      var entries = mutation.items || [];

      for (var i = 0; i < entries.length; i++) {
        var tempKey = '__temp_' + mutation.mutationId + '_' + i;
        var added = addedLines[i];
        if (added && added.key) {
          tempKeyMap.set(tempKey, added.key);
          continue;
        }
        var match = findLineInCart(reconciledCart, {
          variantId: entries[i].id,
          properties: entries[i].properties,
          sellingPlan: entries[i].selling_plan,
        });
        if (match && match.line && match.line.key) {
          tempKeyMap.set(tempKey, match.line.key);
        }
      }
    }

    async function executeAddMutation(mutation) {
      var routes = resolveRoutes();
      var url = ensureJsEndpoint(routes.cart_add_url);
      var sections = capSections(mutation.sections);
      var fetchOptions = {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
      };

      if (isFormData(mutation.rawPayload)) {
        var fd = mutation.rawPayload;
        if (sections.length && typeof fd.has === 'function' && !fd.has('sections')) {
          fd.append('sections', sections.join(','));
        }
        if (mutation.sectionsUrl && typeof fd.has === 'function' && !fd.has('sections_url')) {
          fd.append('sections_url', mutation.sectionsUrl);
        }
        fetchOptions.body = fd;
      } else {
        fetchOptions.headers['Content-Type'] = 'application/json';
        var bodyObj = {};
        if (mutation.rawPayload && Array.isArray(mutation.rawPayload.items)) {
          bodyObj.items = mutation.rawPayload.items;
        } else {
          var single = mutation.items[0];
          bodyObj.id = single.id;
          bodyObj.quantity = single.quantity;
          if (single.properties && Object.keys(single.properties).length) {
            bodyObj.properties = single.properties;
          }
          if (single.selling_plan) {
            bodyObj.selling_plan = single.selling_plan;
          }
        }
        if (sections.length) bodyObj.sections = sections;
        if (mutation.sectionsUrl) bodyObj.sections_url = mutation.sectionsUrl;
        fetchOptions.body = JSON.stringify(bodyObj);
      }

      var response = await fetchFn(url, fetchOptions);
      var data = await parseJsonSafe(response);
      assertApiOk(response, data, false, 422, 'INVENTORY_OR_VALIDATION');

      readSeq += 1;
      var returnedSections = data && data.sections ? data.sections : null;
      isReconciling = true;
      var reconciledCartData = (await syncFromServer({ source: mutation.source, silent: true, raw: true })) || srvState;
      mapConfirmedAddKeys(mutation, data, reconciledCartData);

      var addedItem = (Array.isArray(data.items) && data.items[0]) || data;
      return commitConfirmedCart(mutation, reconciledCartData, returnedSections, 'add', {
        key: (addedItem && addedItem.key) || null,
        id: (addedItem && addedItem.id) || null,
      });
    }

    async function postCartJsonAndCommit(mutation, url, bodyObj, malformedMsg, eventType) {
      var response = await fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify(bodyObj),
      });
      var data = await parseJsonSafe(response);
      assertApiOk(response, data, true, 422, 'INVENTORY_OR_VALIDATION');
      if (!isValidCartObject(data)) throw createStoreError(malformedMsg, 'MALFORMED_CART', { status: response.status });

      readSeq += 1;
      return commitConfirmedCart(mutation, data, data.sections || null, eventType);
    }

    async function executeChangeMutation(mutation) {
      var url = ensureJsEndpoint(resolveRoutes().cart_change_url);
      var sections = capSections(mutation.sections);
      var criteria = { key: mutation.key, variantId: mutation.variantId, properties: mutation.properties, sellingPlan: mutation.sellingPlan };

      function checkResolved(res) {
        if (res && res.ambiguous) {
          throw createStoreError('Ambiguous cart line item; could not resolve unique key', 'AMBIGUOUS_LINE_ITEM', { status: 409 });
        }
        return res && res.line ? res.line.key : null;
      }

      var resolved = findLineInCart(srvState, criteria);
      if (resolved && resolved.ambiguous) {
        await syncFromServer({ source: mutation.source, silent: true }).catch(function () {});
      }
      var targetId = checkResolved(resolved);

      if (!targetId) {
        await syncFromServer({ source: mutation.source, silent: true }).catch(function () {});
        targetId = checkResolved(findLineInCart(srvState, criteria));
      }
      if (!targetId) throw createStoreError('Cart line item no longer exists', 'LINE_NOT_FOUND', { status: 404 });

      var bodyObj = { id: targetId, quantity: mutation.quantity };
      if (sections.length) bodyObj.sections = sections;
      if (mutation.sectionsUrl) bodyObj.sections_url = mutation.sectionsUrl;
      return postCartJsonAndCommit(mutation, url, bodyObj, 'Malformed cart response from /cart/change.js', mutation.type);
    }

    async function executeUpdateMutation(mutation) {
      var url = ensureJsEndpoint(resolveRoutes().cart_update_url);
      var sections = capSections(mutation.sections);
      var bodyObj = {};
      if (mutation.updates) bodyObj.updates = mutation.updates;
      if (mutation.note !== undefined) bodyObj.note = mutation.note;
      if (mutation.attributes) bodyObj.attributes = mutation.attributes;
      if (sections.length) bodyObj.sections = sections;
      if (mutation.sectionsUrl) bodyObj.sections_url = mutation.sectionsUrl;
      return postCartJsonAndCommit(mutation, url, bodyObj, 'Malformed cart response from /cart/update.js', 'update');
    }

    async function handleMutationFailure(mutation, error) {
      dropPending(mutation.mutationId);
      inFlight = null;
      var userMessage = userErrMsg(error);
      if (error && typeof error === 'object') error.userMessage = userMessage;
      lastError = makeErrRec(userMessage, error.code, error.status, mutation.source, mutation, false);
      recompute();
      notifySubscribers({ mutationId: mutation.mutationId, source: mutation.source, type: mutation.type, status: 'error', error: Object.assign({}, lastError) });

      try {
        await syncFromServer({ source: mutation.source, silent: true, broadcastIfChanged: true, preserveError: true });
      } catch (reconcileError) {
        uncertain = true;
        lastError = makeErrRec(
          'Cart state is uncertain after failed reconciliation: ' + (reconcileError.message || 'Network error'),
          'UNCERTAIN_STATE', reconcileError.status, mutation.source, mutation, true
        );
        notifySubscribers({ mutationId: mutation.mutationId, source: mutation.source, type: mutation.type, status: 'uncertain', error: Object.assign({}, lastError) });
      }
    }

    function enqueueMutation(mutation) {
      var unavailErr = availErr(true);
      if (unavailErr) return Promise.reject(unavailErr);

      var run = queueTail.then(async function () {
        if (destroyed) throw createStoreError('CartStore has been destroyed', 'STORE_DESTROYED');
        if (uncertain) throw createStoreError('Cart state is uncertain; call syncFromServer() before mutating', 'UNCERTAIN_STATE');

        inFlight = mutation;
        mutation.status = 'in_flight';
        try {
          if (mutation.type === 'add') return await executeAddMutation(mutation);
          if (mutation.type === 'change' || mutation.type === 'remove') return await executeChangeMutation(mutation);
          if (mutation.type === 'update') return await executeUpdateMutation(mutation);
          throw createStoreError('Unknown mutation type: ' + mutation.type, 'UNKNOWN_MUTATION');
        } catch (err) {
          await handleMutationFailure(mutation, err);
          throw err;
        } finally {
          inFlight = null;
          if (!hasPendingWork() && deferredSync && !destroyed) {
            deferredSync = false;
            triggerRemoteSync();
          }
        }
      });
      queueTail = run.catch(function () {});
      return run;
    }

    function add(payload) {
      var unavailErr = availErr(false);
      if (unavailErr) return Promise.reject(unavailErr);
      var items = extractAddItemsFromPayload(payload);
      if (!items.length) return Promise.reject(createStoreError('No valid item ID provided for add()', 'INVALID_PAYLOAD'));

      var mutation = {
        mutationId: nextMutationId(), seq: mutationSeq, type: 'add', status: 'queued',
        source: (payload && payload.source) || 'cart-store', items: items, rawPayload: payload,
        sections: payload && payload.sections, sectionsUrl: payload && payload.sectionsUrl,
      };
      pending.push(mutation);
      emitOptimistic(mutation);
      return enqueueMutation(mutation);
    }

    function flushDebouncedEntry(logicalKey) {
      var entry = debounced.get(logicalKey);
      if (!entry) return null;

      clearTimeoutFn(entry.timerId);
      debounced.delete(logicalKey);

      pending.push(entry.mutation);
      return bindResolvers(enqueueMutation(entry.mutation), entry.resolvers);
    }

    function change(payload) {
      var unavailErr = availErr(false);
      if (unavailErr) return Promise.reject(unavailErr);
      if (!payload || typeof payload !== 'object') return Promise.reject(createStoreError('Invalid payload for change()', 'INVALID_PAYLOAD'));

      var quantity = Math.max(0, parseInt(payload.quantity, 10) || 0);
      var logicalKey = payload.key || (payload.variantId !== undefined ? 'variant:' + payload.variantId : null);
      if (!logicalKey) return Promise.reject(createStoreError('Line key or variantId is required for change()', 'INVALID_PAYLOAD'));

      var existingEntry = debounced.get(logicalKey);
      if (existingEntry) clearTimeoutFn(existingEntry.timerId);

      var mutation = {
        mutationId: existingEntry ? existingEntry.mutation.mutationId : nextMutationId(),
        seq: existingEntry ? existingEntry.mutation.seq : mutationSeq,
        type: quantity === 0 ? 'remove' : 'change',
        status: 'queued',
        source: payload.source || 'cart-store',
        key: payload.key || null,
        variantId: payload.variantId !== undefined ? payload.variantId : null,
        properties: payload.properties,
        sellingPlan: payload.sellingPlan,
        quantity: quantity,
        sections: payload.sections,
        sectionsUrl: payload.sectionsUrl,
      };
      var resolvers = existingEntry ? existingEntry.resolvers : [];

      return new Promise(function (resolve, reject) {
        resolvers.push({ resolve: resolve, reject: reject });
        if (quantity === 0 || payload.immediate === true) {
          if (existingEntry) debounced.delete(logicalKey);
          pending.push(mutation);
          emitOptimistic(mutation);
          bindResolvers(enqueueMutation(mutation), resolvers);
          return;
        }
        var timerId = setTimeoutFn(function () { flushDebouncedEntry(logicalKey); }, debounceMs);
        debounced.set(logicalKey, { timerId: timerId, mutation: mutation, resolvers: resolvers });
        emitOptimistic(mutation);
      });
    }

    function remove(keyOrOptions, extraOptions) {
      return change(
        typeof keyOrOptions === 'string'
          ? Object.assign({}, extraOptions || {}, { key: keyOrOptions, quantity: 0 })
          : Object.assign({}, keyOrOptions || {}, { quantity: 0 })
      );
    }

    function update(payload) {
      var unavailErr = availErr(false);
      if (unavailErr) return Promise.reject(unavailErr);
      if (!payload || typeof payload !== 'object') return Promise.reject(createStoreError('Invalid payload for update()', 'INVALID_PAYLOAD'));

      var mutation = {
        mutationId: nextMutationId(), seq: mutationSeq, type: 'update', status: 'queued', source: payload.source || 'cart-store',
        updates: payload.updates ? Object.assign({}, payload.updates) : undefined, note: payload.note,
        attributes: payload.attributes ? Object.assign({}, payload.attributes) : undefined,
        sections: payload.sections, sectionsUrl: payload.sectionsUrl,
      };
      pending.push(mutation);
      emitOptimistic(mutation);
      return enqueueMutation(mutation);
    }

    function flush() {
      var flushedPromises = [];
      Array.from(debounced.keys()).forEach(function (k) {
        var p = flushDebouncedEntry(k);
        if (p) flushedPromises.push(p);
      });
      return (async function () {
        var hadFailure = false, firstError = null;
        try {
          await queueTail;
          if (syncPromise) await syncPromise;
          if (flushedPromises.length) {
            var settled = await Promise.allSettled(flushedPromises);
            for (var j = 0; j < settled.length; j++) {
              if (settled[j].status === 'rejected') {
                hadFailure = true;
                if (!firstError) firstError = settled[j].reason;
              }
            }
          }
        } catch (err) {
          hadFailure = true;
          firstError = err;
        }
        if (lastError && !hadFailure) { hadFailure = true; firstError = lastError; }
        return { ok: !hadFailure && !uncertain, error: firstError || lastError || null, cart: getState().cart, serverCart: getState().serverCart };
      })();
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      debounced.forEach(function (entry) {
        clearTimeoutFn(entry.timerId);
        for (var i = 0; i < entry.resolvers.length; i++) {
          entry.resolvers[i].reject(createStoreError('CartStore destroyed before mutation flushed', 'STORE_DESTROYED'));
        }
      });
      debounced.clear();
      pending = [];
      subscribers.clear();
      if (readCtrl && typeof readCtrl.abort === 'function') {
        try { readCtrl.abort(); } catch (_) {}
      }
      if (channel) { try { channel.close(); } catch (_) {} channel = null; }
      if (windowTarget && storageListener) { windowTarget.removeEventListener('storage', storageListener); storageListener = null; }
      if (documentTarget && visibilityListener) { documentTarget.removeEventListener('visibilitychange', visibilityListener); visibilityListener = null; }
    }

    initCrossTabSync();
    return { init: init, getState: getState, subscribe: subscribe, add: add, change: change, remove: remove, update: update, flush: flush, syncFromServer: syncFromServer, destroy: destroy };
  }
  return { createCartStore: createCartStore };
});
