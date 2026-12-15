class CartRemoveButton extends HTMLElement {
  constructor() {
    super();

    this.addEventListener('click', (event) => {
      event.preventDefault();
      const cartItems = this.closest('cart-items') || this.closest('cart-drawer-items');
      cartItems.updateQuantity(this.dataset.index, 0, event);
    });
  }
}

customElements.define('cart-remove-button', CartRemoveButton);

class CartItems extends window.StandardEvents.createViewEventElement(HTMLElement) {
  constructor() {
    super();
    this.lineItemStatusElement =
      document.getElementById('shopping-cart-line-item-status') || document.getElementById('CartDrawer-LineItemStatus');

    // Delegate per-line debouncing to CartStore so optimistic UI updates immediately
    this.debouncedOnChange = (event) => {
      this.onChange(event);
    };
    this.debouncedOnChange.flush = () => window.CartStore?.flush?.();

    this.addEventListener('change', this.debouncedOnChange);
    this.addEventListener('submit', (event) => this.waitForQuantitySave(event));
    this.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || !event.target.matches('.quantity__input')) return;

      event.preventDefault();
      const input = event.target;
      const onChange = () => (this.enterPressedInput = input);
      input.addEventListener('change', onChange, { once: true });
      input.blur();
      input.removeEventListener('change', onChange);
      if (this.enterPressedInput !== input) input.focus();
    });
  }

  cartUpdateUnsubscriber = undefined;
  cartStoreUnsubscriber = undefined;

  static pendingCartDataPromise = null;

  connectedCallback() {
    // The factory base class auto-dispatches cart:view from the
    // `view-event-payload` attribute (Liquid filter output). The drawer
    // sets `view-event-trigger="manual"` to skip auto-dispatch.
    super.connectedCallback();

    this.cartUpdateUnsubscriber = subscribe(PUB_SUB_EVENTS.cartUpdate, (event) => {
      if (event.source === 'cart-items') return;
      // CartStore + DawnAdapter already handle bundled/remote drawer rendering; avoid redundant section_id=cart-drawer GET
      if (
        this.tagName === 'CART-DRAWER-ITEMS' &&
        (event.source === 'cart-store' || event.source === 'product-form' || event.source === 'cross-tab')
      ) {
        return;
      }
      return this.onCartUpdate();
    });

    if (window.CartStore && typeof window.CartStore.subscribe === 'function') {
      this.cartStoreUnsubscriber = window.CartStore.subscribe((state, meta) => {
        this.syncOptimisticDOM(state, meta);
      });
    }
  }

  // Fetches the full cart shape (used to resolve the cart:lines-update event
  // promise after /cart/add.js, which only returns the added line — not the
  // post-mutation cart aggregates). Reuses CartStore when initialized.
  static fetchCartData() {
    const storeState = window.CartStore?.getState?.();
    if (storeState?.isInitialized && storeState.serverCart?.currency) {
      return Promise.resolve(storeState.serverCart);
    }
    if (!CartItems.pendingCartDataPromise) {
      const pendingCartDataPromise = fetch(`${routes.cart_url}.json`)
        .then((response) => response.json())
        .catch(() => null)
        .finally(() => {
          if (CartItems.pendingCartDataPromise === pendingCartDataPromise) CartItems.pendingCartDataPromise = null;
        });

      CartItems.pendingCartDataPromise = pendingCartDataPromise;
    }
    return CartItems.pendingCartDataPromise;
  }

  disconnectedCallback() {
    if (this.cartUpdateUnsubscriber) {
      this.cartUpdateUnsubscriber();
    }
    if (this.cartStoreUnsubscriber) {
      this.cartStoreUnsubscriber();
    }
  }

  static waitingForQuantitySave = false;
  static bypassCheckoutFlush = false;

  async waitForQuantitySave(event) {
    const { submitter } = event;
    if (!submitter || event.defaultPrevented) return;
    if (CartItems.bypassCheckoutFlush) {
      CartItems.bypassCheckoutFlush = false;
      return;
    }
    if (!window.CartStore) return;

    const stateBeforeFlush = window.CartStore.getState();
    if (!stateBeforeFlush.isPending && !stateBeforeFlush.uncertainState) return;

    event.preventDefault();
    if (CartItems.waitingForQuantitySave) return;
    CartItems.waitingForQuantitySave = true;
    submitter.setAttribute('aria-disabled', 'true');

    let flushResult = { ok: false, error: null };
    try {
      flushResult = await window.CartStore.flush();
    } finally {
      CartItems.waitingForQuantitySave = false;
      submitter.removeAttribute('aria-disabled');
    }

    if (!flushResult.ok) {
      const errors = document.getElementById('cart-errors') || document.getElementById('CartDrawer-CartErrors');
      if (errors) {
        errors.textContent =
          flushResult.error?.userMessage ||
          flushResult.error?.message ||
          window.cartStrings?.error ||
          'Unable to update your cart. Please try again.';
      }
      return;
    }

    // The save may have re-rendered the section, so the submitter can be detached.
    const button = submitter.isConnected ? submitter : document.getElementById(submitter.id);
    if (button) {
      CartItems.bypassCheckoutFlush = true;
      button.click();
    }
  }

  resetQuantityInput(id) {
    const input = this.querySelector(`#Quantity-${id}`);
    input.value = input.getAttribute('value');
    this.isEnterPressed = false;
  }

  setValidity(event, index, message) {
    event.target.setCustomValidity(message);
    event.target.reportValidity();
    this.resetQuantityInput(index);
    event.target.select();
  }

  validateQuantity(event) {
    const name =
      this.enterPressedInput === event.target ? event.target.name : document.activeElement.getAttribute('name');
    this.enterPressedInput = null;
    const inputValue = parseInt(event.target.value);
    const index = event.target.dataset.index;
    let message = '';

    if (inputValue < event.target.dataset.min) {
      message = window.quickOrderListStrings.min_error.replace('[min]', event.target.dataset.min);
    } else if (inputValue > parseInt(event.target.max)) {
      message = window.quickOrderListStrings.max_error.replace('[max]', event.target.max);
    } else if (inputValue % parseInt(event.target.step) !== 0) {
      message = window.quickOrderListStrings.step_error.replace('[step]', event.target.step);
    }

    if (message) {
      this.setValidity(event, index, message);
    } else {
      event.target.setCustomValidity('');
      event.target.reportValidity();
      this.updateQuantity(
        index,
        inputValue,
        event,
        name,
        event.target.dataset.quantityVariantId
      );
    }
  }

  onChange(event) {
    this.validateQuantity(event);
  }

  onCartUpdate() {
    if (this.tagName === 'CART-DRAWER-ITEMS') {
      return fetch(`${routes.cart_url}?section_id=cart-drawer`)
        .then((response) => response.text())
        .then((responseText) => {
          const html = new DOMParser().parseFromString(responseText, 'text/html');
          const drawerWrapper = document.querySelector('cart-drawer');
          const sourceDrawer = html.querySelector('cart-drawer');
          const drawerInner = drawerWrapper?.querySelector('.drawer__inner');
          const wasEmpty = drawerWrapper?.classList.contains('is-empty');
          const selectors = ['cart-drawer-items', '.cart-drawer__footer'];
          for (const selector of selectors) {
            const targetElement = document.querySelector(selector);
            const sourceElement = html.querySelector(selector);
            if (targetElement && sourceElement) {
              targetElement.replaceWith(sourceElement);
            }
          }
          if (drawerWrapper && sourceDrawer && drawerInner) {
            const isEmpty = sourceDrawer.classList.contains('is-empty');
            drawerWrapper.classList.toggle('is-empty', isEmpty);
            const checkoutButton = document.getElementById('CartDrawer-Checkout');
            if (checkoutButton) checkoutButton.disabled = isEmpty;
            const sourceEmpty = sourceDrawer.querySelector('.drawer__inner-empty');
            const liveEmpty = drawerInner.querySelector('.drawer__inner-empty');
            if (liveEmpty && !sourceEmpty) liveEmpty.remove();
            if (!liveEmpty && sourceEmpty) drawerInner.prepend(sourceEmpty);
            if (drawerWrapper.classList.contains('active') && wasEmpty !== isEmpty) {
              const container = isEmpty ? drawerInner.querySelector('.drawer__inner-empty') : drawerInner;
              if (container) trapFocus(container, container.querySelector('.drawer__close') || container);
            }
          }
        })
        .catch((e) => {
          console.error(e);
        });
    } else {
      return fetch(`${routes.cart_url}?section_id=main-cart-items`)
        .then((response) => response.text())
        .then((responseText) => {
          const html = new DOMParser().parseFromString(responseText, 'text/html');
          const sourceQty = html.querySelector('cart-items');
          this.innerHTML = sourceQty.innerHTML;
        })
        .catch((e) => {
          console.error(e);
        });
    }
  }

  getSectionsToRender() {
    return [
      {
        id: 'main-cart-items',
        section: document.getElementById('main-cart-items').dataset.id,
        selector: '.js-contents',
      },
      {
        id: 'cart-icon-bubble',
        section: 'cart-icon-bubble',
        selector: '.shopify-section',
      },
      {
        id: 'cart-live-region-text',
        section: 'cart-live-region-text',
        selector: '.shopify-section',
      },
      {
        id: 'main-cart-footer',
        section: document.getElementById('main-cart-footer').dataset.id,
        selector: '.js-contents',
      },
    ];
  }

  static provisionalFormatters = new Map();

  formatProvisionalMoney(cents, currency) {
    if (typeof cents !== 'number') return null;
    const locale = document.documentElement.lang || undefined;
    const curr = currency || 'USD';
    const key = `${locale || ''}|${curr}`;
    try {
      let formatter = CartItems.provisionalFormatters.get(key);
      if (!formatter) {
        formatter = new Intl.NumberFormat(locale, { style: 'currency', currency: curr });
        CartItems.provisionalFormatters.set(key, formatter);
      }
      return formatter.format(cents / 100);
    } catch (_) {
      return null;
    }
  }

  syncOptimisticDOM(state, meta) {
    if (!state || !state.cart) return;
    const itemsByKey = new Map((state.cart.items || []).map((item) => [item.key, item]));
    const forceInputSync = meta?.status === 'error' || meta?.status === 'sync' || meta?.status === 'uncertain';
    const shouldUpdateTotals =
      state.isPending ||
      meta?.status === 'error' ||
      meta?.status === 'sync' ||
      meta?.status === 'uncertain' ||
      (meta?.status === 'confirmed' && !meta?.sections);
    const currency = state.cart.currency || 'USD';

    this.querySelectorAll('.quantity__input[data-quantity-line-key]').forEach((input) => {
      const key = input.dataset.quantityLineKey;
      const row = input.closest('.cart-item');
      const item = itemsByKey.get(key);

      if (!item) {
        if (row) {
          row.hidden = true;
          row.setAttribute('aria-hidden', 'true');
          row.classList.add('cart-item--optimistic-removed');
        }
        return;
      }

      if (row && row.classList.contains('cart-item--optimistic-removed')) {
        row.hidden = false;
        row.removeAttribute('aria-hidden');
        row.classList.remove('cart-item--optimistic-removed');
      }

      if ((document.activeElement !== input || forceInputSync) && String(input.value) !== String(item.quantity)) {
        input.value = String(item.quantity);
      }

      if (shouldUpdateTotals && row) {
        const lineCents =
          typeof item.final_line_price === 'number'
            ? item.final_line_price
            : typeof item.line_price === 'number'
              ? item.line_price
              : typeof item.price === 'number'
                ? item.price * item.quantity
                : null;
        const formattedLine = this.formatProvisionalMoney(lineCents, currency);
        if (formattedLine) {
          const linePriceEl =
            row.querySelector('.cart-item__totals .price--end') ||
            row.querySelector('.cart-item__totals .price');
          if (linePriceEl) linePriceEl.textContent = formattedLine;
        }
      }
    });

    if (shouldUpdateTotals && typeof state.cart.total_price === 'number') {
      const formattedTotal = this.formatProvisionalMoney(state.cart.total_price, currency);
      if (formattedTotal) {
        const footerTotal =
          document.querySelector('#main-cart-footer .totals__total-value') ||
          document.querySelector('.cart-drawer__footer .totals__total-value');
        if (footerTotal) {
          footerTotal.textContent = formattedTotal;
        }
      }
    }
  }

  updateQuantity(line, quantity, event, name, variantId) {
    const eventTarget = event.currentTarget instanceof CartRemoveButton ? 'clear' : 'change';
    const cartPerformanceUpdateMarker = CartPerformance.createStartingMarker(`${eventTarget}:user-action`);

    const action = quantity === 0 ? 'remove' : 'update';
    const quantityInput = this.querySelector(`#Quantity-${line}`) || this.querySelector(`#Drawer-quantity-${line}`);
    const lineVariantId = variantId || quantityInput?.dataset.quantityVariantId;
    const lineKey = quantityInput?.dataset.quantityLineKey;
    const linesUpdateDeferred = this.createCartLinesUpdateEvent(action, lineVariantId, quantity, lineKey);

    // Cache sections before the fetch so we read dataset.id while elements still exist in the DOM
    const sectionsToRender = this.getSectionsToRender();
    const sectionIds = sectionsToRender.map((section) => section.section);

    if (!window.CartStore) {
      const err = new Error(window.cartStrings?.error || 'Unable to update your cart. Please try again.');
      this.dispatchCartErrorEvent(err.message, 'SERVICE_UNAVAILABLE');
      linesUpdateDeferred?.reject(err);
      return;
    }

    const mutationPromise =
      quantity === 0
        ? window.CartStore.remove(lineKey || { variantId: lineVariantId }, {
            variantId: lineVariantId,
            sections: sectionIds,
            sectionsUrl: window.location.pathname,
            source: 'cart-items',
          })
        : window.CartStore.change({
            key: lineKey,
            variantId: lineVariantId,
            quantity,
            sections: sectionIds,
            sectionsUrl: window.location.pathname,
            source: 'cart-items',
          });

    mutationPromise
      .then(async (result) => {
        const parsedState = result.serverCart;
        this.resolveCartLinesUpdate(linesUpdateDeferred, parsedState);

        // Skip intermediate DOM replacement when newer optimistic mutations are still pending
        if (result.sectionsStale) {
          return;
        }

        let sections = result.sections;
        const hasMissingSection =
          !sections || sectionIds.some((id) => sections[id] === null || sections[id] === undefined);
        if (hasMissingSection && window.__dawnCartAdapter?.fetchReadOnlySections) {
          const recovered = await window.__dawnCartAdapter.fetchReadOnlySections(sectionIds, window.location.pathname);
          if (recovered) sections = recovered;
        }

        CartPerformance.measure(`${eventTarget}:paint-updated-sections`, () => {
          const activeEl = document.activeElement;
          const activeId = activeEl && this.contains(activeEl) ? activeEl.id : null;
          const activeName = activeEl && this.contains(activeEl) ? activeEl.getAttribute('name') : name;
          const selectionStart = activeEl && typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null;
          const selectionEnd = activeEl && typeof activeEl.selectionEnd === 'number' ? activeEl.selectionEnd : null;

          this.classList.toggle('is-empty', parsedState.item_count === 0);
          const cartDrawerWrapper = document.querySelector('cart-drawer');
          const cartFooter = document.getElementById('main-cart-footer');

          if (cartFooter) cartFooter.classList.toggle('is-empty', parsedState.item_count === 0);
          if (cartDrawerWrapper) cartDrawerWrapper.classList.toggle('is-empty', parsedState.item_count === 0);

          if (sections) {
            sectionsToRender.forEach((section) => {
              const html = sections[section.section];
              if (!html) return;
              const container = document.getElementById(section.id);
              if (!container) return;
              const elementToReplace = container.querySelector(section.selector) || container;
              elementToReplace.innerHTML = this.getSectionInnerHTML(html, section.selector);
            });
          }

          this.updateLiveRegions(line, '');

          const restoredById = activeId ? document.getElementById(activeId) : null;
          const lineItem =
            document.getElementById(`CartItem-${line}`) || document.getElementById(`CartDrawer-Item-${line}`);
          const targetFocus =
            restoredById || (lineItem && activeName ? lineItem.querySelector(`[name="${activeName}"]`) : null);

          if (targetFocus) {
            cartDrawerWrapper ? trapFocus(cartDrawerWrapper, targetFocus) : targetFocus.focus();
            if (selectionStart !== null && typeof targetFocus.setSelectionRange === 'function') {
              try {
                targetFocus.setSelectionRange(selectionStart, selectionEnd);
              } catch (_) {}
            }
          } else if (parsedState.item_count === 0 && cartDrawerWrapper?.querySelector('.drawer__inner-empty')) {
            trapFocus(cartDrawerWrapper.querySelector('.drawer__inner-empty'), cartDrawerWrapper.querySelector('a'));
          } else if (document.querySelector('.cart-item') && cartDrawerWrapper) {
            trapFocus(cartDrawerWrapper, document.querySelector('.cart-item__name'));
          }
        });
      })
      .catch((e) => {
        const errorMessage =
          e?.userMessage || e?.message || window.cartStrings?.error || 'Unable to update your cart. Please try again.';
        const errorCode = e?.code === 'INVENTORY_OR_VALIDATION' ? 'INVALID' : 'SERVICE_UNAVAILABLE';
        this.dispatchCartErrorEvent(errorMessage, errorCode);
        linesUpdateDeferred?.reject(e);

        const currentState = window.CartStore.getState();
        this.syncOptimisticDOM(currentState, { status: 'error' });

        const quantityElement =
          document.getElementById(`Quantity-${line}`) || document.getElementById(`Drawer-quantity-${line}`);
        if (quantityElement) {
          const confirmedItem = (currentState.cart.items || []).find((item) => item.key === lineKey);
          if (confirmedItem) {
            quantityElement.value = String(confirmedItem.quantity);
          } else {
            quantityElement.value = quantityElement.getAttribute('value');
          }
        }

        const lineItemError =
          document.getElementById(`Line-item-error-${line}`) || document.getElementById(`CartDrawer-LineItemError-${line}`);
        if (lineItemError) {
          this.updateLiveRegions(line, errorMessage);
        } else {
          const errors = document.getElementById('cart-errors') || document.getElementById('CartDrawer-CartErrors');
          if (errors) errors.textContent = errorMessage;
        }

        this.querySelector(`#CartItem-${line}, #CartDrawer-Item-${line}`)
          ?.querySelector(`[name="${name}"]`)
          ?.focus();
      })
      .finally(() => {
        CartPerformance.measureFromMarker(`${eventTarget}:user-action`, cartPerformanceUpdateMarker);
      });
  }

  createCartLinesUpdateEvent(action, variantId, quantity, lineKey) {
    const { CartLinesUpdateEvent } = window.StandardEvents || {};
    if (!CartLinesUpdateEvent || !variantId) return null;
    // No AJAX line key on the row — likely cached HTML rendered before this
    // attribute landed. Skip dispatch rather than emit an event with id: ''.
    if (!lineKey) return null;

    const deferred = CartLinesUpdateEvent.createPromise();
    this.dispatchEvent(
      new CartLinesUpdateEvent({
        action,
        context: 'cart',
        lines: [{ id: lineKey, quantity }],
        promise: deferred.promise,
      })
    );
    return deferred;
  }

  resolveCartLinesUpdate(deferred, parsedState) {
    if (!deferred) return;
    const { CartLinesUpdateEvent } = window.StandardEvents || {};
    if (!CartLinesUpdateEvent) return;

    deferred.resolve({ cart: CartLinesUpdateEvent.createCartFromAjaxResponse(parsedState) });
  }

  dispatchCartErrorEvent(message, code) {
    const { CartErrorEvent } = window.StandardEvents || {};
    if (!CartErrorEvent) return;
    this.dispatchEvent(new CartErrorEvent({ error: message, code }));
  }

  updateLiveRegions(line, message) {
    const lineItemError =
      document.getElementById(`Line-item-error-${line}`) || document.getElementById(`CartDrawer-LineItemError-${line}`);
    if (lineItemError) lineItemError.querySelector('.cart-item__error-text').textContent = message;

    this.lineItemStatusElement.setAttribute('aria-hidden', true);

    const cartStatus =
      document.getElementById('cart-live-region-text') || document.getElementById('CartDrawer-LiveRegionText');
    cartStatus.setAttribute('aria-hidden', false);

    setTimeout(() => {
      cartStatus.setAttribute('aria-hidden', true);
    }, 1000);
  }

  getSectionInnerHTML(html, selector) {
    return new DOMParser().parseFromString(html, 'text/html').querySelector(selector).innerHTML;
  }
}

customElements.define('cart-items', CartItems);

if (!customElements.get('cart-note')) {
  customElements.define(
    'cart-note',
    class CartNote extends HTMLElement {
      constructor() {
        super();

        this.addEventListener(
          'input',
          debounce((event) => {
            const newNote = event.target.value;
            const noteDeferred = this.dispatchNoteUpdateEvent(newNote);

            if (!window.CartStore) {
              noteDeferred?.reject(new Error('CartStore unavailable'));
              return;
            }

            window.CartStore.update({ note: newNote, source: 'cart-note' })
              .then((result) => {
                if (noteDeferred) {
                  const { CartNoteUpdateEvent } = window.StandardEvents || {};
                  if (CartNoteUpdateEvent) {
                    noteDeferred.resolve({ cart: CartNoteUpdateEvent.createCartFromAjaxResponse(result.serverCart) });
                  }
                }
                CartPerformance.measureFromEvent('note-update:user-action', event);
              })
              .catch((e) => {
                noteDeferred?.reject(e);
                const { CartErrorEvent } = window.StandardEvents || {};
                if (CartErrorEvent) {
                  this.dispatchEvent(
                    new CartErrorEvent({
                      error:
                        e?.userMessage ||
                        e?.message ||
                        window.cartStrings?.error ||
                        'Unable to update your cart. Please try again.',
                      code: e.code === 'INVENTORY_OR_VALIDATION' ? 'INVALID' : 'SERVICE_UNAVAILABLE',
                    })
                  );
                }
              });
          }, ON_CHANGE_DEBOUNCE_TIMER)
        );
      }

      dispatchNoteUpdateEvent(newNote) {
        const { CartNoteUpdateEvent } = window.StandardEvents || {};
        if (!CartNoteUpdateEvent) return null;

        const context = this.closest('dialog') || this.closest('cart-drawer') ? 'dialog' : 'cart';
        const deferred = CartNoteUpdateEvent.createPromise();

        this.dispatchEvent(
          new CartNoteUpdateEvent({
            context,
            note: newNote,
            promise: deferred.promise,
          })
        );

        return deferred;
      }
    }
  );
}
