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
      token: null,
      note: null,
      attributes: {},
      original_total_price: 0,
      total_price: 0,
      total_discount: 0,
      total_weight: 0,
      item_count: 0,
      items: [],
      currency: null,
      requires_shipping: false,
      cart_level_discount_applications: [],
    };
  }

  function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      return value.map(deepClone);
    }
    var copy = {};
    var keys = Object.keys(value);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      copy[key] = deepClone(value[key]);
    }
    return copy;
  }

  function isValidCartObject(cart) {
    return (
      Boolean(cart) &&
      typeof cart === 'object' &&
      Array.isArray(cart.items) &&
      typeof cart.item_count === 'number'
    );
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
    if (!rootUrl || typeof rootUrl !== 'string') return '/';
    return rootUrl.endsWith('/') ? rootUrl : rootUrl + '/';
  }

  function normalizeCartPayloadUrl(url, fallback) {
    var target = url || fallback;
    if (!target) return fallback;
    return target;
  }

  function isFormData(value) {
    return typeof FormData !== 'undefined' && value instanceof FormData;
  }

  function parseFormDataEntries(formData) {
    var entries = [];
    if (!formData || typeof formData.forEach !== 'function') return entries;
    formData.forEach(function (value, key) {
      entries.push([key, value]);
    });
    return entries;
  }

  function extractAddItemsFromPayload(payload) {
    if (isFormData(payload)) {
      var entries = parseFormDataEntries(payload);
      var singleItem = { id: null, quantity: 1, properties: {}, selling_plan: null };
      var itemsMap = {};
      var hasIndexedItems = false;

      for (var i = 0; i < entries.length; i++) {
        var key = entries[i][0];
        var val = entries[i][1];

        var indexedMatch = key.match(/^items\[(\d+)\]\[(\w+)\](?:\[([^\]]+)\])?$/);
        if (indexedMatch) {
          hasIndexedItems = true;
          var idx = indexedMatch[1];
          var field = indexedMatch[2];
          var propName = indexedMatch[3];
          if (!itemsMap[idx]) itemsMap[idx] = { id: null, quantity: 1, properties: {}, selling_plan: null };
          if (field === 'id') itemsMap[idx].id = val;
          else if (field === 'quantity') itemsMap[idx].quantity = Math.max(1, parseInt(val, 10) || 1);
          else if (field === 'selling_plan') itemsMap[idx].selling_plan = val || null;
          else if (field === 'properties' && propName) {
            itemsMap[idx].properties[propName] = typeof val === 'string' ? val : '[File]';
          }
          continue;
        }

        if (key === 'id') singleItem.id = val;
        else if (key === 'quantity') singleItem.quantity = Math.max(1, parseInt(val, 10) || 1);
        else if (key === 'selling_plan') singleItem.selling_plan = val || null;
        else {
          var propMatch = key.match(/^properties\[([^\]]+)\]$/);
          if (propMatch) {
            singleItem.properties[propMatch[1]] = typeof val === 'string' ? val : '[File]';
          }
        }
      }

      if (hasIndexedItems) {
        return Object.keys(itemsMap)
          .sort(function (a, b) {
            return Number(a) - Number(b);
          })
          .map(function (k) {
            return itemsMap[k];
          })
          .filter(function (item) {
            return item.id !== null && item.id !== '';
          });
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
      return [
        {
          id: payload.id,
          quantity: Math.max(1, parseInt(payload.quantity, 10) || 1),
          properties: payload.properties ? Object.assign({}, payload.properties) : {},
          selling_plan: payload.selling_plan || null,
        },
      ];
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

    var BroadcastChannelCtor =
      opts.BroadcastChannel !== undefined
        ? opts.BroadcastChannel
        : typeof globalThis !== 'undefined' && typeof globalThis.BroadcastChannel === 'function'
          ? globalThis.BroadcastChannel
          : null;

    var storageObj = opts.storage !== undefined ? opts.storage : getDefaultStorage();
    var windowTarget =
      opts.windowTarget !== undefined
        ? opts.windowTarget
        : typeof window !== 'undefined'
          ? window
          : null;
    var documentTarget =
      opts.documentTarget !== undefined
        ? opts.documentTarget
        : typeof document !== 'undefined'
          ? document
          : null;

    var channelName = opts.channelName || DEFAULT_CHANNEL_NAME;
    var storageKey = opts.storageKey || DEFAULT_STORAGE_KEY;

    // State
    var serverState = isValidCartObject(opts.initialCart) ? deepClone(opts.initialCart) : createEmptyCart();
    var isInitialized = isValidCartObject(opts.initialCart);
    var isReconciling = false;
    var uncertainState = false;
    var lastError = null;

    var pendingMutations = [];
    var inFlightMutation = null;
    var debouncedChanges = new Map();
    var tempKeyMap = new Map(); // tempKey -> confirmed line key
    var subscribers = new Set();

    var mutationSeq = 0;
    var serverVersion = isInitialized ? 1 : 0;
    var readSeq = 0;
    var activeReadController = null;
    var initPromise = null;
    var queueTail = Promise.resolve();
    var deferredSync = false;
    var syncInFlightPromise = null;
    var destroyed = false;

    var optimisticState = deepClone(serverState);

    // Cross-tab resources
    var channel = null;
    var lastSyncSeqSeen = 0;
    var storageListener = null;
    var visibilityListener = null;

    function getDefaultStorage() {
      try {
        if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
          return globalThis.localStorage;
        }
      } catch (_) {
        return null;
      }
      return null;
    }

    function resolveRoutes() {
      var injected = opts.routes || {};
      var shopifyRoot =
        injected.root ||
        (typeof window !== 'undefined' && window.Shopify && window.Shopify.routes && window.Shopify.routes.root) ||
        '/';
      var root = normalizeRootUrl(shopifyRoot);
      var globalRoutes = (typeof window !== 'undefined' && window.routes) || {};

      return {
        root: root,
        cart_url: normalizeCartPayloadUrl(injected.cart_url || globalRoutes.cart_url, root + 'cart'),
        cart_add_url: normalizeCartPayloadUrl(injected.cart_add_url || globalRoutes.cart_add_url, root + 'cart/add.js'),
        cart_change_url: normalizeCartPayloadUrl(
          injected.cart_change_url || globalRoutes.cart_change_url,
          root + 'cart/change.js'
        ),
        cart_update_url: normalizeCartPayloadUrl(
          injected.cart_update_url || globalRoutes.cart_update_url,
          root + 'cart/update.js'
        ),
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
        var entry = itemsToAdd[i];
        var qty = Math.max(1, parseInt(entry.quantity, 10) || 1);
        var variantIdNum = Number(entry.id);
        var match = findLineInCart(draft, {
          variantId: variantIdNum,
          properties: entry.properties || {},
          sellingPlan: entry.selling_plan || null,
        });

        if (match && match.line) {
          match.line.quantity += qty;
          if (typeof match.line.final_price === 'number') {
            match.line.final_line_price = match.line.final_price * match.line.quantity;
          }
          if (typeof match.line.price === 'number') {
            match.line.line_price = match.line.price * match.line.quantity;
          }
        } else {
          var tempKey = '__temp_' + mutation.mutationId + '_' + i;
          draft.items.push({
            key: tempKey,
            id: variantIdNum,
            variant_id: variantIdNum,
            quantity: qty,
            properties: normalizeProperties(entry.properties),
            selling_plan_id: entry.selling_plan || null,
            is_provisional: true,
          });
        }
        draft.item_count += qty;
      }
    }

    function applyChangeToDraftCart(draft, mutation) {
      var match = findLineInCart(draft, {
        key: mutation.key,
        variantId: mutation.variantId,
        properties: mutation.properties,
        sellingPlan: mutation.sellingPlan,
      });

      if (!match || match.ambiguous || !match.line) return;

      var line = match.line;
      var nextQty = Math.max(0, parseInt(mutation.quantity, 10) || 0);
      var delta = nextQty - line.quantity;

      draft.item_count = Math.max(0, draft.item_count + delta);

      if (nextQty === 0) {
        draft.items.splice(match.index, 1);
      } else {
        line.quantity = nextQty;
        if (typeof line.final_price === 'number') {
          line.final_line_price = line.final_price * nextQty;
        }
        if (typeof line.price === 'number') {
          line.line_price = line.price * nextQty;
        }
      }
    }

    function applyUpdateToDraftCart(draft, mutation) {
      if (mutation.note !== undefined) {
        draft.note = mutation.note;
      }
      if (mutation.attributes && typeof mutation.attributes === 'object') {
        draft.attributes = Object.assign({}, draft.attributes || {}, mutation.attributes);
      }
      if (mutation.updates && typeof mutation.updates === 'object') {
        var updateKeys = Object.keys(mutation.updates);
        for (var i = 0; i < updateKeys.length; i++) {
          var keyOrId = updateKeys[i];
          var qty = Math.max(0, parseInt(mutation.updates[keyOrId], 10) || 0);
          var match = findLineInCart(draft, { key: keyOrId });
          if (!match && /^\d+$/.test(keyOrId)) {
            match = findLineInCart(draft, { variantId: Number(keyOrId) });
          }
          if (match && match.line) {
            var delta = qty - match.line.quantity;
            draft.item_count = Math.max(0, draft.item_count + delta);
            if (qty === 0) {
              draft.items.splice(match.index, 1);
            } else {
              match.line.quantity = qty;
            }
          }
        }
      }
    }

    function recalculateDraftTotals(draft) {
      var totalPrice = 0;
      var hasAllPrices = true;
      var count = 0;

      for (var i = 0; i < draft.items.length; i++) {
        var item = draft.items[i];
        count += item.quantity;
        if (typeof item.final_line_price === 'number') {
          totalPrice += item.final_line_price;
        } else if (typeof item.line_price === 'number') {
          totalPrice += item.line_price;
        } else if (typeof item.price === 'number') {
          totalPrice += item.price * item.quantity;
        } else {
          hasAllPrices = false;
        }
      }

      draft.item_count = count;
      if (hasAllPrices && draft.items.length === 0) {
        draft.total_price = 0;
      } else if (hasAllPrices) {
        draft.total_price = totalPrice;
      }
    }

    function recomputeOptimisticState() {
      var draft = deepClone(serverState);
      var allMutations = pendingMutations.slice();

      debouncedChanges.forEach(function (entry) {
        allMutations.push(entry.mutation);
      });

      allMutations.sort(function (a, b) {
        return a.seq - b.seq;
      });

      for (var i = 0; i < allMutations.length; i++) {
        var mut = allMutations[i];
        if (mut.type === 'add') {
          applyAddToDraftCart(draft, mut);
        } else if (mut.type === 'change' || mut.type === 'remove') {
          applyChangeToDraftCart(draft, mut);
        } else if (mut.type === 'update') {
          applyUpdateToDraftCart(draft, mut);
        }
      }

      recalculateDraftTotals(draft);
      optimisticState = draft;
    }

    function getState() {
      return {
        cart: deepClone(optimisticState),
        serverCart: deepClone(serverState),
        isPending: pendingMutations.length > 0 || debouncedChanges.size > 0 || inFlightMutation !== null,
        pendingCount: pendingMutations.length + debouncedChanges.size,
        error: lastError ? Object.assign({}, lastError) : null,
        isInitialized: isInitialized,
        isReconciling: isReconciling,
        uncertainState: uncertainState,
      };
    }

    function notifySubscribers(meta) {
      if (!subscribers.size) return;

      var snapshot = getState();
      var eventMeta = Object.assign(
        {
          mutationId: null,
          source: 'cart-store',
          type: 'state',
          status: 'updated',
          sections: null,
          sectionsStale: snapshot.isPending,
          serverVersion: serverVersion,
          error: snapshot.error,
        },
        meta || {}
      );

      var list = Array.from(subscribers);
      for (var i = 0; i < list.length; i++) {
        var isLast = i === list.length - 1;
        try {
          list[i](isLast ? snapshot : deepClone(snapshot), isLast ? eventMeta : deepClone(eventMeta));
        } catch (_) {
          // Isolate subscriber exceptions so queue and sibling subscribers continue safely
        }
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

    function extractShopifyErrorMessage(data, fallbackStatus) {
      if (data && typeof data === 'object') {
        return data.description || data.message || data.errors || ('Cart request failed (' + fallbackStatus + ')');
      }
      return 'Cart request failed (' + fallbackStatus + ')';
    }

    function hasCartChanged(prev, next) {
      if (!prev || !next) return true;
      if (prev.token !== next.token) return true;
      if (prev.item_count !== next.item_count) return true;
      if (prev.total_price !== next.total_price) return true;
      if ((prev.note || null) !== (next.note || null)) return true;
      var prevItems = Array.isArray(prev.items) ? prev.items : [];
      var nextItems = Array.isArray(next.items) ? next.items : [];
      if (prevItems.length !== nextItems.length) return true;
      for (var i = 0; i < prevItems.length; i++) {
        if (
          prevItems[i].key !== nextItems[i].key ||
          prevItems[i].quantity !== nextItems[i].quantity ||
          prevItems[i].final_line_price !== nextItems[i].final_line_price
        ) {
          return true;
        }
      }
      return false;
    }

    function normalizeUserErrorMessage(error) {
      var fallback =
        opts.networkErrorMessage ||
        (typeof window !== 'undefined' && window.cartStrings && window.cartStrings.error) ||
        'Unable to update your cart. Please try again.';
      if (!error) return fallback;
      if (error.code === 'INVENTORY_OR_VALIDATION' || error.status === 422) {
        return error.message || fallback;
      }
      if (error.name === 'TypeError' || error.code === 'FETCH_UNAVAILABLE' || (error.status && error.status >= 500)) {
        return fallback;
      }
      if (typeof error.message === 'string' && /failed to fetch|networkerror|load failed/i.test(error.message)) {
        return fallback;
      }
      return error.message || fallback;
    }

    function applyConfirmedServerCart(nextCart, meta) {
      serverState = deepClone(nextCart);
      isInitialized = true;
      uncertainState = false;
      serverVersion += 1;
      recomputeOptimisticState();
      if (meta) {
        notifySubscribers(meta);
      }
    }

    function broadcastInvalidation() {
      var message = {
        type: 'CART_INVALIDATED',
        tabId: tabId,
        timestamp: nowFn(),
        seq: ++lastSyncSeqSeen,
      };

      if (channel) {
        try {
          channel.postMessage(message);
          return;
        } catch (_) {
          // Fall through to storage fallback if BroadcastChannel fails
        }
      }

      if (storageObj && typeof storageObj.setItem === 'function') {
        try {
          storageObj.setItem(storageKey, JSON.stringify(message));
        } catch (_) {
          // Ignore storage quota / private mode errors
        }
      }
    }

    function handleIncomingSyncMessage(rawMessage) {
      if (destroyed || !rawMessage || typeof rawMessage !== 'object') return;
      if (rawMessage.type !== 'CART_INVALIDATED') return;
      if (rawMessage.tabId === tabId) return;

      if (hasPendingWork()) {
        deferredSync = true;
        return;
      }

      if (documentTarget && documentTarget.visibilityState === 'hidden') {
        deferredSync = true;
        return;
      }

      triggerRemoteSync();
    }

    function hasPendingWork() {
      return pendingMutations.length > 0 || debouncedChanges.size > 0 || inFlightMutation !== null;
    }

    function hasQueuedOrDebouncedWork() {
      return pendingMutations.length > 0 || debouncedChanges.size > 0;
    }

    function triggerRemoteSync() {
      if (destroyed) return;
      if (syncInFlightPromise) {
        deferredSync = true;
        return syncInFlightPromise;
      }

      syncInFlightPromise = syncFromServer({ fromCrossTab: true })
        .catch(function () {
          // Errors are already recorded on store state
        })
        .finally(function () {
          syncInFlightPromise = null;
          if (deferredSync && !hasPendingWork() && !destroyed) {
            deferredSync = false;
            triggerRemoteSync();
          }
        });

      return syncInFlightPromise;
    }

    function initCrossTabSync() {
      var channelReady = false;
      if (BroadcastChannelCtor) {
        try {
          channel = new BroadcastChannelCtor(channelName);
          channel.onmessage = function (event) {
            handleIncomingSyncMessage(event && event.data);
          };
          channelReady = true;
        } catch (_) {
          channel = null;
        }
      }

      if (!channelReady && windowTarget && typeof windowTarget.addEventListener === 'function') {
        storageListener = function (event) {
          if (!event || event.key !== storageKey || !event.newValue) return;
          try {
            var parsed = JSON.parse(event.newValue);
            handleIncomingSyncMessage(parsed);
          } catch (_) {
            // Ignore malformed storage payload
          }
        };
        windowTarget.addEventListener('storage', storageListener);
      }

      if (documentTarget && typeof documentTarget.addEventListener === 'function') {
        visibilityListener = function () {
          if (documentTarget.visibilityState === 'visible') {
            if (hasPendingWork()) {
              deferredSync = true;
            } else if (deferredSync) {
              deferredSync = false;
              triggerRemoteSync();
            }
          }
        };
        documentTarget.addEventListener('visibilitychange', visibilityListener);
      }
    }

    async function syncFromServer(syncOpts) {
      if (destroyed) {
        throw createStoreError('CartStore has been destroyed', 'STORE_DESTROYED');
      }
      if (!fetchFn) {
        throw createStoreError('Fetch API is unavailable', 'FETCH_UNAVAILABLE');
      }

      var optionsObj = syncOpts || {};
      var currentReadSeq = ++readSeq;

      if (activeReadController && typeof activeReadController.abort === 'function') {
        try {
          activeReadController.abort();
        } catch (_) {
          // Ignore abort errors
        }
      }

      var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      activeReadController = controller;

      var routes = resolveRoutes();
      var url = ensureJsEndpoint(routes.cart_url);

      isReconciling = true;
      if (!optionsObj.silent) {
        notifySubscribers({
          source: optionsObj.source || (optionsObj.fromCrossTab ? 'cross-tab' : 'cart-store'),
          type: 'sync',
          status: 'reconciling',
        });
      }

      try {
        var fetchOptions = {
          method: 'GET',
          cache: 'no-store',
          headers: {
            Accept: 'application/json',
          },
        };
        if (controller) {
          fetchOptions.signal = controller.signal;
        }

        var response = await fetchFn(url, fetchOptions);
        var data = await parseJsonSafe(response);

        if (!response.ok || (data && data.status && data.status >= 400)) {
          throw createStoreError(
            extractShopifyErrorMessage(data, response.status),
            response.status === 429 ? 'RATE_LIMITED' : 'HTTP_ERROR',
            { status: response.status }
          );
        }

        if (!isValidCartObject(data)) {
          throw createStoreError('Malformed cart payload received from server', 'MALFORMED_CART');
        }

        // Ignore stale read if a newer read or server write completed after this read started
        if (currentReadSeq !== readSeq) {
          isReconciling = false;
          return optionsObj.raw ? null : getState();
        }

        if (optionsObj.raw) {
          isReconciling = false;
          return data;
        }

        var wasInitialized = isInitialized;
        var changed = !wasInitialized || hasCartChanged(serverState, data);

        if (!optionsObj.preserveError) {
          lastError = null;
        }
        isReconciling = false;
        if (changed) {
          applyConfirmedServerCart(data, {
            source: optionsObj.source || (optionsObj.fromCrossTab ? 'cross-tab' : 'cart-store'),
            type: 'sync',
            status: 'confirmed',
            changed: true,
          });
        } else {
          serverState = deepClone(data);
          isInitialized = true;
          uncertainState = false;
          recomputeOptimisticState();
          notifySubscribers({
            source: optionsObj.source || (optionsObj.fromCrossTab ? 'cross-tab' : 'cart-store'),
            type: 'sync',
            status: 'confirmed',
            changed: false,
          });
        }

        if (optionsObj.broadcastIfChanged && changed) {
          broadcastInvalidation();
        }

        return getState();
      } catch (err) {
        if (err && err.name === 'AbortError') {
          return getState();
        }
        isReconciling = false;
        if (currentReadSeq === readSeq) {
          lastError = {
            message: err.message || 'Failed to sync cart',
            code: err.code || 'SYNC_ERROR',
            status: err.status || null,
            source: optionsObj.source || 'cart-store',
            type: 'sync',
            uncertainState: uncertainState,
          };
          notifySubscribers({
            source: lastError.source,
            type: 'sync',
            status: 'error',
            error: Object.assign({}, lastError),
          });
        }
        throw err;
      } finally {
        if (activeReadController === controller) {
          activeReadController = null;
        }
      }
    }

    function init() {
      if (isInitialized) {
        return Promise.resolve(getState());
      }
      if (!initPromise) {
        initPromise = syncFromServer({ source: 'init', silent: true }).finally(function () {
          initPromise = null;
        });
      }
      return initPromise;
    }

    function removePendingMutation(mutationId) {
      pendingMutations = pendingMutations.filter(function (m) {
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

      if (!response.ok || (data && data.status && data.status >= 400)) {
        throw createStoreError(
          extractShopifyErrorMessage(data, response.status),
          response.status === 422 ? 'INVENTORY_OR_VALIDATION' : 'HTTP_ERROR',
          { status: response.status, payload: data }
        );
      }

      // Bump readSeq so any earlier in-flight GET /cart.js cannot overwrite this newer write
      readSeq += 1;

      var returnedSections = data && data.sections ? data.sections : null;

      // /cart/add.js returns the added item(s), not the full cart. Perform 1 centralized reconciliation fetch.
      isReconciling = true;
      var reconciledCartData = await syncFromServer({ source: mutation.source, silent: true, raw: true });
      if (!reconciledCartData) {
        reconciledCartData = serverState;
      }

      // Atomic reconciliation: map keys, remove completed mutation, apply server state, and recompute optimistic state BEFORE notifying
      mapConfirmedAddKeys(mutation, data, reconciledCartData);
      removePendingMutation(mutation.mutationId);
      inFlightMutation = null;
      lastError = null;
      applyConfirmedServerCart(reconciledCartData);

      var addedKey = data && (data.key || (Array.isArray(data.items) && data.items[0] && data.items[0].key)) || null;
      var addedId = data && (data.id || (Array.isArray(data.items) && data.items[0] && data.items[0].id)) || null;
      var hasMore = hasQueuedOrDebouncedWork();
      notifySubscribers({
        mutationId: mutation.mutationId,
        source: mutation.source,
        type: 'add',
        status: 'confirmed',
        key: addedKey,
        id: addedId,
        sections: returnedSections,
        sectionsStale: hasMore,
      });

      broadcastInvalidation();

      return {
        ok: true,
        key: addedKey,
        id: addedId,
        cart: getState().cart,
        serverCart: getState().serverCart,
        sections: returnedSections,
        sectionsStale: hasMore,
        mutationId: mutation.mutationId,
      };
    }

    async function executeChangeMutation(mutation) {
      var routes = resolveRoutes();
      var url = ensureJsEndpoint(routes.cart_change_url);
      var sections = capSections(mutation.sections);

      // Resolve key against latest confirmed serverState
      var resolved = findLineInCart(serverState, {
        key: mutation.key,
        variantId: mutation.variantId,
        properties: mutation.properties,
        sellingPlan: mutation.sellingPlan,
      });

      if (resolved && resolved.ambiguous) {
        await syncFromServer({ source: mutation.source, silent: true }).catch(function () {});
        throw createStoreError('Ambiguous cart line item; could not resolve unique key', 'AMBIGUOUS_LINE_ITEM', {
          status: 409,
        });
      }

      var targetId = resolved && resolved.line ? resolved.line.key : null;

      if (!targetId) {
        // Reconcile once with server in case serverState was stale
        await syncFromServer({ source: mutation.source, silent: true }).catch(function () {});
        resolved = findLineInCart(serverState, {
          key: mutation.key,
          variantId: mutation.variantId,
          properties: mutation.properties,
          sellingPlan: mutation.sellingPlan,
        });
        if (resolved && resolved.ambiguous) {
          throw createStoreError('Ambiguous cart line item; could not resolve unique key', 'AMBIGUOUS_LINE_ITEM', {
            status: 409,
          });
        }
        targetId = resolved && resolved.line ? resolved.line.key : null;
      }

      if (!targetId) {
        throw createStoreError('Cart line item no longer exists', 'LINE_NOT_FOUND', { status: 404 });
      }

      var bodyObj = {
        id: targetId,
        quantity: mutation.quantity,
      };
      if (sections.length) bodyObj.sections = sections;
      if (mutation.sectionsUrl) bodyObj.sections_url = mutation.sectionsUrl;

      var response = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify(bodyObj),
      });

      var data = await parseJsonSafe(response);

      if (!response.ok || (data && data.status && data.status >= 400) || (data && data.errors)) {
        throw createStoreError(
          extractShopifyErrorMessage(data, response.status),
          response.status === 422 ? 'INVENTORY_OR_VALIDATION' : 'HTTP_ERROR',
          { status: response.status, payload: data }
        );
      }

      if (!isValidCartObject(data)) {
        throw createStoreError('Malformed cart response from /cart/change.js', 'MALFORMED_CART', {
          status: response.status,
        });
      }

      readSeq += 1;
      var returnedSections = data.sections || null;
      removePendingMutation(mutation.mutationId);
      inFlightMutation = null;
      lastError = null;
      applyConfirmedServerCart(data);

      var hasMore = hasQueuedOrDebouncedWork();
      notifySubscribers({
        mutationId: mutation.mutationId,
        source: mutation.source,
        type: mutation.type,
        status: 'confirmed',
        sections: returnedSections,
        sectionsStale: hasMore,
      });

      broadcastInvalidation();

      return {
        ok: true,
        cart: getState().cart,
        serverCart: getState().serverCart,
        sections: returnedSections,
        sectionsStale: hasMore,
        mutationId: mutation.mutationId,
      };
    }

    async function executeUpdateMutation(mutation) {
      var routes = resolveRoutes();
      var url = ensureJsEndpoint(routes.cart_update_url);
      var sections = capSections(mutation.sections);

      var bodyObj = {};
      if (mutation.updates) bodyObj.updates = mutation.updates;
      if (mutation.note !== undefined) bodyObj.note = mutation.note;
      if (mutation.attributes) bodyObj.attributes = mutation.attributes;
      if (sections.length) bodyObj.sections = sections;
      if (mutation.sectionsUrl) bodyObj.sections_url = mutation.sectionsUrl;

      var response = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify(bodyObj),
      });

      var data = await parseJsonSafe(response);

      if (!response.ok || (data && data.status && data.status >= 400) || (data && data.errors)) {
        throw createStoreError(
          extractShopifyErrorMessage(data, response.status),
          response.status === 422 ? 'INVENTORY_OR_VALIDATION' : 'HTTP_ERROR',
          { status: response.status, payload: data }
        );
      }

      if (!isValidCartObject(data)) {
        throw createStoreError('Malformed cart response from /cart/update.js', 'MALFORMED_CART', {
          status: response.status,
        });
      }

      readSeq += 1;
      var returnedSections = data.sections || null;
      removePendingMutation(mutation.mutationId);
      inFlightMutation = null;
      lastError = null;
      applyConfirmedServerCart(data);

      var hasMore = hasQueuedOrDebouncedWork();
      notifySubscribers({
        mutationId: mutation.mutationId,
        source: mutation.source,
        type: 'update',
        status: 'confirmed',
        sections: returnedSections,
        sectionsStale: hasMore,
      });

      broadcastInvalidation();

      return {
        ok: true,
        cart: getState().cart,
        serverCart: getState().serverCart,
        sections: returnedSections,
        sectionsStale: hasMore,
        mutationId: mutation.mutationId,
      };
    }

    async function handleMutationFailure(mutation, error) {
      removePendingMutation(mutation.mutationId);
      inFlightMutation = null;
      var userMessage = normalizeUserErrorMessage(error);
      if (error && typeof error === 'object') {
        error.userMessage = userMessage;
      }
      lastError = {
        message: userMessage,
        code: error.code || 'CART_ERROR',
        status: error.status || null,
        source: mutation.source || 'cart-store',
        mutationId: mutation.mutationId,
        type: mutation.type,
        lineKey: mutation.key || null,
        variantId: mutation.variantId || null,
        uncertainState: false,
      };

      recomputeOptimisticState();
      notifySubscribers({
        mutationId: mutation.mutationId,
        source: mutation.source,
        type: mutation.type,
        status: 'error',
        error: Object.assign({}, lastError),
      });

      // Reconcile with Shopify because 422 / network errors can leave partial server changes
      try {
        await syncFromServer({
          source: mutation.source,
          silent: true,
          broadcastIfChanged: true,
          preserveError: true,
        });
      } catch (reconcileError) {
        uncertainState = true;
        lastError = {
          message: 'Cart state is uncertain after failed reconciliation: ' + (reconcileError.message || 'Network error'),
          code: 'UNCERTAIN_STATE',
          status: reconcileError.status || null,
          source: mutation.source || 'cart-store',
          mutationId: mutation.mutationId,
          type: mutation.type,
          lineKey: mutation.key || null,
          variantId: mutation.variantId || null,
          uncertainState: true,
        };
        notifySubscribers({
          mutationId: mutation.mutationId,
          source: mutation.source,
          type: mutation.type,
          status: 'uncertain',
          error: Object.assign({}, lastError),
        });
      }
    }

    function enqueueMutation(mutation) {
      if (destroyed) {
        return Promise.reject(createStoreError('CartStore has been destroyed', 'STORE_DESTROYED'));
      }
      if (!fetchFn) {
        return Promise.reject(createStoreError('Fetch API is unavailable', 'FETCH_UNAVAILABLE'));
      }

      var run = queueTail.then(async function () {
        if (destroyed) {
          throw createStoreError('CartStore has been destroyed', 'STORE_DESTROYED');
        }
        if (uncertainState) {
          throw createStoreError(
            'Cart state is uncertain; call syncFromServer() before mutating',
            'UNCERTAIN_STATE'
          );
        }

        inFlightMutation = mutation;
        mutation.status = 'in_flight';

        try {
          if (mutation.type === 'add') {
            return await executeAddMutation(mutation);
          }
          if (mutation.type === 'change' || mutation.type === 'remove') {
            return await executeChangeMutation(mutation);
          }
          if (mutation.type === 'update') {
            return await executeUpdateMutation(mutation);
          }
          throw createStoreError('Unknown mutation type: ' + mutation.type, 'UNKNOWN_MUTATION');
        } catch (err) {
          await handleMutationFailure(mutation, err);
          throw err;
        } finally {
          inFlightMutation = null;
          if (!hasPendingWork() && deferredSync && !destroyed) {
            deferredSync = false;
            triggerRemoteSync();
          }
        }
      });

      queueTail = run.catch(function () {
        // Never allow a failed mutation to break subsequent queued mutations
      });

      return run;
    }

    function add(payload) {
      if (destroyed) {
        return Promise.reject(createStoreError('CartStore has been destroyed', 'STORE_DESTROYED'));
      }

      var items = extractAddItemsFromPayload(payload);
      if (!items.length) {
        return Promise.reject(createStoreError('No valid item ID provided for add()', 'INVALID_PAYLOAD'));
      }

      var mutationId = nextMutationId();
      var mutation = {
        mutationId: mutationId,
        seq: mutationSeq,
        type: 'add',
        status: 'queued',
        source: (payload && payload.source) || 'cart-store',
        items: items,
        rawPayload: payload,
        sections: payload && payload.sections,
        sectionsUrl: payload && payload.sectionsUrl,
      };

      pendingMutations.push(mutation);
      lastError = null;
      recomputeOptimisticState();
      notifySubscribers({
        mutationId: mutationId,
        source: mutation.source,
        type: 'add',
        status: 'optimistic',
      });

      return enqueueMutation(mutation);
    }

    function flushDebouncedEntry(logicalKey) {
      var entry = debouncedChanges.get(logicalKey);
      if (!entry) return null;

      clearTimeoutFn(entry.timerId);
      debouncedChanges.delete(logicalKey);

      pendingMutations.push(entry.mutation);
      var promise = enqueueMutation(entry.mutation);

      promise.then(
        function (result) {
          for (var i = 0; i < entry.resolvers.length; i++) {
            entry.resolvers[i].resolve(result);
          }
        },
        function (err) {
          for (var i = 0; i < entry.resolvers.length; i++) {
            entry.resolvers[i].reject(err);
          }
        }
      );

      return promise;
    }

    function change(payload) {
      if (destroyed) {
        return Promise.reject(createStoreError('CartStore has been destroyed', 'STORE_DESTROYED'));
      }
      if (!payload || typeof payload !== 'object') {
        return Promise.reject(createStoreError('Invalid payload for change()', 'INVALID_PAYLOAD'));
      }

      var quantity = Math.max(0, parseInt(payload.quantity, 10) || 0);
      var logicalKey = payload.key || (payload.variantId !== undefined ? 'variant:' + payload.variantId : null);
      if (!logicalKey) {
        return Promise.reject(createStoreError('Line key or variantId is required for change()', 'INVALID_PAYLOAD'));
      }

      var existingEntry = debouncedChanges.get(logicalKey);
      if (existingEntry) {
        clearTimeoutFn(existingEntry.timerId);
      }

      var mutationId = existingEntry ? existingEntry.mutation.mutationId : nextMutationId();
      var seq = existingEntry ? existingEntry.mutation.seq : mutationSeq;

      var mutation = {
        mutationId: mutationId,
        seq: seq,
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

        // Removing an item supersedes pending debounced changes and executes immediately
        if (quantity === 0 || payload.immediate === true) {
          if (existingEntry) {
            debouncedChanges.delete(logicalKey);
          }
          pendingMutations.push(mutation);
          lastError = null;
          recomputeOptimisticState();
          notifySubscribers({
            mutationId: mutationId,
            source: mutation.source,
            type: mutation.type,
            status: 'optimistic',
          });

          enqueueMutation(mutation).then(
            function (result) {
              for (var i = 0; i < resolvers.length; i++) resolvers[i].resolve(result);
            },
            function (err) {
              for (var i = 0; i < resolvers.length; i++) resolvers[i].reject(err);
            }
          );
          return;
        }

        var timerId = setTimeoutFn(function () {
          flushDebouncedEntry(logicalKey);
        }, debounceMs);

        debouncedChanges.set(logicalKey, {
          timerId: timerId,
          mutation: mutation,
          resolvers: resolvers,
        });

        lastError = null;
        recomputeOptimisticState();
        notifySubscribers({
          mutationId: mutationId,
          source: mutation.source,
          type: mutation.type,
          status: 'optimistic',
        });
      });
    }

    function remove(keyOrOptions, extraOptions) {
      if (typeof keyOrOptions === 'string') {
        return change(Object.assign({}, extraOptions || {}, { key: keyOrOptions, quantity: 0 }));
      }
      return change(Object.assign({}, keyOrOptions || {}, { quantity: 0 }));
    }

    function update(payload) {
      if (destroyed) {
        return Promise.reject(createStoreError('CartStore has been destroyed', 'STORE_DESTROYED'));
      }
      if (!payload || typeof payload !== 'object') {
        return Promise.reject(createStoreError('Invalid payload for update()', 'INVALID_PAYLOAD'));
      }

      var mutationId = nextMutationId();
      var mutation = {
        mutationId: mutationId,
        seq: mutationSeq,
        type: 'update',
        status: 'queued',
        source: payload.source || 'cart-store',
        updates: payload.updates ? Object.assign({}, payload.updates) : undefined,
        note: payload.note,
        attributes: payload.attributes ? Object.assign({}, payload.attributes) : undefined,
        sections: payload.sections,
        sectionsUrl: payload.sectionsUrl,
      };

      pendingMutations.push(mutation);
      lastError = null;
      recomputeOptimisticState();
      notifySubscribers({
        mutationId: mutationId,
        source: mutation.source,
        type: 'update',
        status: 'optimistic',
      });

      return enqueueMutation(mutation);
    }

    async function flush() {
      var keys = Array.from(debouncedChanges.keys());
      var flushedPromises = [];
      for (var i = 0; i < keys.length; i++) {
        var p = flushDebouncedEntry(keys[i]);
        if (p) flushedPromises.push(p);
      }

      var hadFailure = false;
      var firstError = null;

      try {
        await queueTail;
        if (syncInFlightPromise) {
          await syncInFlightPromise;
        }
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

      if (lastError && !hadFailure) {
        // Check if an already-queued mutation failed during queueTail wait
        hadFailure = true;
        firstError = lastError;
      }

      return {
        ok: !hadFailure && !uncertainState,
        error: firstError || lastError || null,
        cart: getState().cart,
        serverCart: getState().serverCart,
      };
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;

      debouncedChanges.forEach(function (entry) {
        clearTimeoutFn(entry.timerId);
        for (var i = 0; i < entry.resolvers.length; i++) {
          entry.resolvers[i].reject(createStoreError('CartStore destroyed before mutation flushed', 'STORE_DESTROYED'));
        }
      });
      debouncedChanges.clear();
      pendingMutations = [];
      subscribers.clear();

      if (activeReadController && typeof activeReadController.abort === 'function') {
        try {
          activeReadController.abort();
        } catch (_) {}
      }

      if (channel) {
        try {
          channel.close();
        } catch (_) {}
        channel = null;
      }

      if (windowTarget && storageListener) {
        windowTarget.removeEventListener('storage', storageListener);
        storageListener = null;
      }

      if (documentTarget && visibilityListener) {
        documentTarget.removeEventListener('visibilitychange', visibilityListener);
        visibilityListener = null;
      }
    }

    initCrossTabSync();

    return {
      init: init,
      getState: getState,
      subscribe: subscribe,
      add: add,
      change: change,
      remove: remove,
      update: update,
      flush: flush,
      syncFromServer: syncFromServer,
      destroy: destroy,
    };
  }

  return {
    createCartStore: createCartStore,
  };
});
