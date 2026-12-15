(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    var api = factory();
    root.createCartStoreDawnAdapter = api.createCartStoreDawnAdapter;
    if (typeof window !== 'undefined' && window.CartStore && !window.__dawnCartAdapter) {
      window.__dawnCartAdapter = api.createCartStoreDawnAdapter({
        store: window.CartStore,
        document: document,
        window: window,
        fetch: typeof fetch === 'function' ? fetch.bind(window) : null,
        publish: typeof publish === 'function' ? publish : null,
        subscribe: typeof subscribe === 'function' ? subscribe : null,
        events: typeof PUB_SUB_EVENTS !== 'undefined' ? PUB_SUB_EVENTS : null,
      });
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function createCartStoreDawnAdapter(options) {
    var opts = options || {};
    var store = opts.store;
    var doc = opts.document || (typeof document !== 'undefined' ? document : null);
    var win = opts.window || (typeof window !== 'undefined' ? window : null);
    var fetchFn = opts.fetch || (typeof globalThis !== 'undefined' && globalThis.fetch ? globalThis.fetch.bind(globalThis) : null);
    var publishFn = opts.publish || (typeof publish === 'function' ? publish : null);
    var subscribeFn = opts.subscribe || (typeof subscribe === 'function' ? subscribe : null);
    var events = opts.events || (typeof PUB_SUB_EVENTS !== 'undefined' ? PUB_SUB_EVENTS : null);

    if (!store) return null;

    var isPublishingToDawn = false;
    var lastPublishedKey = null;
    var lastErrorKey = null;
    var remoteSectionAbortController = null;
    var remoteSectionSeq = 0;

    function updateHeaderCartCount(itemCount) {
      if (!doc) return;
      var bubbleContainer = doc.getElementById('cart-icon-bubble');
      if (!bubbleContainer) return;

      var count = Math.max(0, parseInt(itemCount, 10) || 0);
      var existingBadge = bubbleContainer.querySelector('.cart-count-bubble');

      if (count === 0) {
        if (existingBadge) {
          existingBadge.remove();
        }
        return;
      }

      if (!existingBadge) {
        existingBadge = doc.createElement('div');
        existingBadge.className = 'cart-count-bubble';
        var hiddenSpan = doc.createElement('span');
        hiddenSpan.className = 'visually-hidden';
        existingBadge.appendChild(hiddenSpan);
        bubbleContainer.appendChild(existingBadge);
      }

      var visibleSpan = existingBadge.querySelector('span[aria-hidden="true"]');
      if (count < 100) {
        if (!visibleSpan) {
          visibleSpan = doc.createElement('span');
          visibleSpan.setAttribute('aria-hidden', 'true');
          existingBadge.prepend(visibleSpan);
        }
        if (visibleSpan.textContent !== String(count)) {
          visibleSpan.textContent = String(count);
        }
      } else if (visibleSpan) {
        visibleSpan.remove();
      }

      var a11ySpan = existingBadge.querySelector('.visually-hidden');
      if (a11ySpan) {
        a11ySpan.textContent = String(count);
      }
    }

    function updateDrawerPendingState(isPending) {
      if (!doc) return;
      var drawer = doc.querySelector('cart-drawer');
      if (!drawer) return;
      drawer.classList.toggle('cart-drawer--pending', Boolean(isPending));
      drawer.setAttribute('aria-busy', isPending ? 'true' : 'false');
    }

    async function fetchReadOnlySections(sectionIds, sectionsUrl) {
      if (!fetchFn || !sectionIds || !sectionIds.length) return null;

      var currentSeq = ++remoteSectionSeq;
      if (remoteSectionAbortController && typeof remoteSectionAbortController.abort === 'function') {
        try {
          remoteSectionAbortController.abort();
        } catch (_) {}
      }

      var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      remoteSectionAbortController = controller;

      var cartUrl = (win && win.routes && win.routes.cart_url) || '/cart';
      var separator = cartUrl.indexOf('?') === -1 ? '?' : '&';
      var url = cartUrl + separator + 'sections=' + encodeURIComponent(sectionIds.join(','));
      if (sectionsUrl) {
        url += '&sections_url=' + encodeURIComponent(sectionsUrl);
      }

      try {
        var fetchOpts = { method: 'GET', cache: 'no-store' };
        if (controller) fetchOpts.signal = controller.signal;
        var res = await fetchFn(url, fetchOpts);
        if (!res.ok) return null;
        var json = await res.json();
        if (currentSeq !== remoteSectionSeq) return null;
        return json;
      } catch (err) {
        if (err && err.name === 'AbortError') return null;
        return null;
      } finally {
        if (remoteSectionAbortController === controller) {
          remoteSectionAbortController = null;
        }
      }
    }

    function applySectionHtmlToDrawer(sectionHtml, itemCount) {
      if (!doc || !sectionHtml || typeof DOMParser === 'undefined') return;
      var drawer = doc.querySelector('cart-drawer');
      if (!drawer) return;

      var parsed = new DOMParser().parseFromString(sectionHtml, 'text/html');
      var sourceDrawer = parsed.querySelector('cart-drawer');
      var targetInner = drawer.querySelector('.drawer__inner');
      var sourceInner = sourceDrawer && sourceDrawer.querySelector('.drawer__inner');

      if (targetInner && sourceInner) {
        var wasActive = drawer.classList.contains('active');
        var activeEl = doc.activeElement;
        var focusId = activeEl && drawer.contains(activeEl) ? activeEl.id : null;

        drawer.classList.toggle('is-empty', itemCount === 0);
        targetInner.innerHTML = sourceInner.innerHTML;

        // Preserve open/closed state; never reopen a closed drawer on remote sync
        if (wasActive && focusId) {
          var nextFocus = doc.getElementById(focusId) || drawer.querySelector('.drawer__close');
          if (nextFocus && typeof nextFocus.focus === 'function') {
            nextFocus.focus();
          }
        }
      }
    }

    function applySectionHtmlToBubble(sectionHtml) {
      if (!doc || !sectionHtml || typeof DOMParser === 'undefined') return;
      var bubble = doc.getElementById('cart-icon-bubble');
      if (!bubble) return;

      var parsed = new DOMParser().parseFromString(sectionHtml, 'text/html');
      var nextBubble = parsed.getElementById('cart-icon-bubble') || parsed.querySelector('.shopify-section');
      if (nextBubble) {
        bubble.innerHTML = nextBubble.innerHTML;
      }
    }

    async function handleRemoteSyncRender(state) {
      if (!doc) return;
      var mainCartItems = doc.getElementById('main-cart-items');
      var mainCartFooter = doc.getElementById('main-cart-footer');
      var drawer = doc.querySelector('cart-drawer');

      var sectionsToFetch = ['cart-icon-bubble'];
      if (mainCartItems && mainCartItems.dataset && mainCartItems.dataset.id) {
        sectionsToFetch.push(mainCartItems.dataset.id);
      }
      if (mainCartFooter && mainCartFooter.dataset && mainCartFooter.dataset.id) {
        sectionsToFetch.push(mainCartFooter.dataset.id);
      }
      if (drawer && !mainCartItems) {
        sectionsToFetch.push('cart-drawer');
      }

      var sections = await fetchReadOnlySections(sectionsToFetch, win && win.location ? win.location.pathname : '/');
      if (!sections) return;

      // Do not overwrite newer local optimistic state if a mutation started while fetching
      if (store.getState().isPending) return;

      if (sections['cart-icon-bubble']) {
        applySectionHtmlToBubble(sections['cart-icon-bubble']);
      }
      if (drawer && sections['cart-drawer']) {
        applySectionHtmlToDrawer(sections['cart-drawer'], state.serverCart.item_count);
      }
      if (mainCartItems && mainCartItems.dataset && mainCartItems.dataset.id && sections[mainCartItems.dataset.id]) {
        applyCartPageSection(mainCartItems, sections[mainCartItems.dataset.id], '.js-contents', state.serverCart.item_count);
      }
      if (mainCartFooter && mainCartFooter.dataset && mainCartFooter.dataset.id && sections[mainCartFooter.dataset.id]) {
        applyCartPageSection(mainCartFooter, sections[mainCartFooter.dataset.id], '.js-contents', state.serverCart.item_count);
      }
    }

    function applyCartPageSection(container, sectionHtml, selector, itemCount) {
      if (!doc || !container || !sectionHtml || typeof DOMParser === 'undefined') return;
      var parsed = new DOMParser().parseFromString(sectionHtml, 'text/html');
      var source = parsed.querySelector(selector);
      var target = container.querySelector(selector);
      if (source && target) {
        var activeEl = doc.activeElement;
        var activeId = activeEl && container.contains(activeEl) ? activeEl.id : null;
        container.classList.toggle('is-empty', itemCount === 0);
        target.innerHTML = source.innerHTML;
        if (activeId) {
          var nextFocus = doc.getElementById(activeId);
          if (nextFocus && typeof nextFocus.focus === 'function') nextFocus.focus();
        }
      }
    }

    function publishDawnCartUpdate(meta, state) {
      if (!publishFn || !events || !events.cartUpdate) return;
      var dedupeKey = String(meta.serverVersion);
      if (lastPublishedKey === dedupeKey) return;
      lastPublishedKey = dedupeKey;

      isPublishingToDawn = true;
      try {
        publishFn(events.cartUpdate, {
          source: meta.source || 'cart-store',
          productVariantId: meta.id || undefined,
          cartData: state.serverCart,
        });
      } finally {
        isPublishingToDawn = false;
      }
    }

    function publishDawnCartError(meta, state) {
      if (!publishFn || !events || !events.cartError) return;
      var err = meta.error || state.error;
      if (!err) return;
      var dedupeKey = String(meta.mutationId || '') + ':' + String(err.message);
      if (lastErrorKey === dedupeKey) return;
      lastErrorKey = dedupeKey;

      isPublishingToDawn = true;
      try {
        publishFn(events.cartError, {
          source: meta.source || 'cart-store',
          productVariantId: err.variantId || undefined,
          errors: err.message,
          message: err.message,
        });
      } finally {
        isPublishingToDawn = false;
      }
    }

    var unsubscribeStore = store.subscribe(function (state, meta) {
      // 1. Optimistic header count & drawer pending indicator
      updateHeaderCartCount(state.cart.item_count);
      updateDrawerPendingState(state.isPending);

      // 2. Never publish Dawn global events or trigger section renders for optimistic states
      if (meta.status === 'optimistic' || meta.status === 'reconciling') {
        return;
      }

      // 3. Confirmed server states (mutations or syncs)
      if (meta.status === 'confirmed') {
        if (meta.type === 'sync' && meta.changed === false) {
          return;
        }
        // Prevent note updates from triggering drawer rebuilds or analytics events
        if (meta.type === 'update' && meta.source === 'cart-note') {
          return;
        }
        if (meta.source === 'cross-tab' || meta.source === 'external-refresh') {
          handleRemoteSyncRender(state);
        }
        publishDawnCartUpdate(meta, state);
        return;
      }

      // 4. Errors & rollbacks
      if (meta.status === 'error' || meta.status === 'uncertain') {
        publishDawnCartError(meta, state);
      }
    });

    function destroy() {
      if (typeof unsubscribeStore === 'function') unsubscribeStore();
      if (remoteSectionAbortController && typeof remoteSectionAbortController.abort === 'function') {
        try {
          remoteSectionAbortController.abort();
        } catch (_) {}
      }
    }

    return {
      updateHeaderCartCount: updateHeaderCartCount,
      fetchReadOnlySections: fetchReadOnlySections,
      destroy: destroy,
    };
  }

  return {
    createCartStoreDawnAdapter: createCartStoreDawnAdapter,
  };
});
