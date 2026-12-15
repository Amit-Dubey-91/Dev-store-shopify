(function () {
  'use strict';

  if (typeof window === 'undefined' || typeof window.createCartStore !== 'function') return;
  if (window.CartStore) return;

  function readInitialCart() {
    var el = document.getElementById('cart-store-initial-state');
    if (!el || !el.textContent) return null;

    try {
      var parsed = JSON.parse(el.textContent);
      if (
        parsed &&
        typeof parsed === 'object' &&
        Array.isArray(parsed.items) &&
        typeof parsed.item_count === 'number'
      ) {
        return parsed;
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  function readRoutes() {
    var root = (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';
    var globalRoutes = window.routes || {};
    return {
      root: root,
      cart_url: globalRoutes.cart_url,
      cart_add_url: globalRoutes.cart_add_url,
      cart_change_url: globalRoutes.cart_change_url,
      cart_update_url: globalRoutes.cart_update_url,
    };
  }

  var initialCart = readInitialCart();
  var store = window.createCartStore({
    initialCart: initialCart,
    routes: readRoutes(),
  });

  window.CartStore = store;

  if (!initialCart) {
    store.init().catch(function () {
      // Graceful degradation: Dawn's DOM components continue functioning if initial sync fails
    });
  }
})();

