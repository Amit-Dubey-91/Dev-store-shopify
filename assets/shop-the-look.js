if (!customElements.get('shop-the-look-modal')) {
  customElements.define(
    'shop-the-look-modal',
    class ShopTheLookModal extends ModalDialog {
      constructor() {
        super();
        this.cache = new Map();
        this.abortController = null;
        this.currentProduct = null;
        this.currentOpener = null;
        this.isSubmitting = false;
        this.initialized = false;

        this.dialogElement = this.querySelector('[role="dialog"]');
        this.loadingElement = this.querySelector('.shop-the-look-modal__loading');
        this.bodyElement = this.querySelector('[data-modal-body]');
        this.errorIconTemplate = this.querySelector('template[data-error-icon]');
        this.successIconTemplate = this.querySelector('template[data-success-icon]');
        this.spinnerIconTemplate = this.querySelector('template[data-spinner-icon]');
      }

      connectedCallback() {
        super.connectedCallback();
        if (this.initialized) return;
        this.initialized = true;

        this.sectionId = this.dataset.section;
        this.bindSectionHotspots();
        this.bindSectionUnload();
      }

      bindSectionHotspots() {
        const container = document.getElementById(`ShopTheLook-${this.sectionId}`);
        if (!container) return;

        container.addEventListener('click', (event) => {
          const hotspot = event.target.closest('.shop-the-look__hotspot[data-product-handle]');
          if (!hotspot || hotspot.disabled) return;
          this.openForHotspot(hotspot);
        });
      }

      bindSectionUnload() {
        if (!window.Shopify || !Shopify.designMode) return;

        this.onSectionUnload = (event) => {
          if (event.detail?.sectionId !== this.sectionId) return;
          this.abortController?.abort();
          if (this.hasAttribute('open')) {
            this.hide(true);
          }
          document.removeEventListener('shopify:section:unload', this.onSectionUnload);
          this.remove();
        };

        document.addEventListener('shopify:section:unload', this.onSectionUnload);
      }

      openForHotspot(hotspot) {
        const handle = hotspot.dataset.productHandle;
        if (!handle) return;

        this.currentOpener = hotspot;
        this.currentProduct = null;
        this.isSubmitting = false;

        super.show(hotspot);

        if (this.cache.has(handle)) {
          this.renderProduct(this.cache.get(handle));
          return;
        }

        this.fetchProduct(handle);
      }

      hide(preventFocus = false) {
        this.abortController?.abort();
        this.abortController = null;
        this.isSubmitting = false;

        if (preventFocus) {
          this.openedBy = null;
        }

        super.hide();

        if (this.bodyElement) {
          this.bodyElement.innerHTML = '';
        }
        this.setLoading(false);
      }

      setLoading(isLoading) {
        if (!this.loadingElement || !this.dialogElement) return;
        this.loadingElement.classList.toggle('hidden', !isLoading);
        this.dialogElement.setAttribute('aria-busy', isLoading ? 'true' : 'false');
      }

      async fetchProduct(handle) {
        this.abortController?.abort();
        const controller = new AbortController();
        this.abortController = controller;

        this.setLoading(true);
        if (this.bodyElement) {
          this.bodyElement.innerHTML = '';
        }

        const rootUrl = this.normalizeRootUrl(this.dataset.rootUrl || '/');
        const endpoint = `${rootUrl}products/${encodeURIComponent(handle)}.js`;

        try {
          const response = await fetch(endpoint, {
            signal: controller.signal,
            headers: {
              Accept: 'application/json',
            },
          });

          if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
          }

          const product = await response.json();
          if (this.abortController !== controller) return;

          this.cache.set(handle, product);
          this.renderProduct(product);
        } catch (error) {
          if (error.name === 'AbortError' || this.abortController !== controller) return;
          this.renderFetchError(handle);
        } finally {
          if (this.abortController === controller) {
            this.setLoading(false);
          }
        }
      }

      normalizeRootUrl(rootUrl) {
        return rootUrl.endsWith('/') ? rootUrl : `${rootUrl}/`;
      }

      renderFetchError(handle) {
        if (!this.bodyElement) return;
        const message = this.dataset.errorLoadMessage || 'Unable to load product details. Please try again.';
        const retryLabel = this.dataset.retryLabel || 'Retry';

        this.bodyElement.innerHTML = `
          <div class="shop-the-look-modal__error" role="alert">
            <h2 id="ShopTheLookModalTitle-${this.escapeHtml(this.sectionId)}" class="h3">
              ${this.escapeHtml(window.cartStrings?.error || 'Error')}
            </h2>
            <p>${this.escapeHtml(message)}</p>
            <button type="button" class="button button--secondary" data-retry-fetch>
              ${this.escapeHtml(retryLabel)}
            </button>
          </div>
        `;

        const retryBtn = this.bodyElement.querySelector('[data-retry-fetch]');
        if (retryBtn) {
          retryBtn.addEventListener('click', () => this.fetchProduct(handle));
          retryBtn.focus();
        }
      }

      renderProduct(product) {
        if (!this.bodyElement) return;
        this.currentProduct = product;

        const initialVariant = this.getInitialVariant(product);
        const options = this.normalizeOptions(product);
        const hasRealOptions = !(
          options.length === 1 &&
          options[0].name === 'Title' &&
          product.variants.length === 1 &&
          product.variants[0].title === 'Default Title'
        );

        const initialImage =
          initialVariant?.featured_image?.src || product.featured_image || product.images?.[0] || '';
        const productUrl = product.url || this.currentOpener?.dataset.productUrl || '#';
        const quantityLabel = this.dataset.quantityLabel || 'Quantity';
        const viewProductLabel = this.dataset.viewProductLabel || 'View full details';

        const optionsMarkup = hasRealOptions
          ? `
            <div class="shop-the-look-modal__options">
              ${options
                .map((option, index) => {
                  const selectedValue = initialVariant?.options?.[index] ?? option.values[0] ?? '';
                  const selectId = `ShopTheLookOption-${this.escapeHtml(this.sectionId)}-${index}`;
                  return `
                    <div class="shop-the-look-modal__option-group">
                      <label class="form__label" for="${selectId}">
                        ${this.escapeHtml(option.name)}
                      </label>
                      <div class="select">
                        <select
                          id="${selectId}"
                          class="select__select"
                          data-option-index="${index}"
                        >
                          ${option.values
                            .map(
                              (value) => `
                                <option value="${this.escapeHtml(value)}"${
                                value === selectedValue ? ' selected' : ''
                              }>
                                  ${this.escapeHtml(value)}
                                </option>
                              `
                            )
                            .join('')}
                        </select>
                        <span class="svg-wrapper">
                          <svg aria-hidden="true" focusable="false" class="icon icon-caret" viewBox="0 0 10 6">
                            <path fill-rule="evenodd" clip-rule="evenodd" d="M9.354.646a.5.5 0 00-.708 0L5 4.293 1.354.646a.5.5 0 00-.708.708l4 4a.5.5 0 00.708 0l4-4a.5.5 0 000-.708z" fill="currentColor"></path>
                          </svg>
                        </span>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          `
          : '';

        const mediaMarkup = initialImage
          ? `
            <div class="shop-the-look-modal__media">
              <img
                src="${this.escapeHtml(this.getSizedImageUrl(initialImage, 800))}"
                alt="${this.escapeHtml(product.title)}"
                class="shop-the-look-modal__image"
                loading="eager"
                data-product-image
              >
            </div>
          `
          : `<div class="shop-the-look-modal__media"></div>`;

        this.bodyElement.innerHTML = `
          <div class="shop-the-look-modal__product">
            ${mediaMarkup}
            <div class="shop-the-look-modal__details">
              <h2 id="ShopTheLookModalTitle-${this.escapeHtml(this.sectionId)}" class="shop-the-look-modal__title h2">
                <a href="${this.escapeHtml(productUrl)}">${this.escapeHtml(product.title)}</a>
              </h2>

              <div class="shop-the-look-modal__price-row" data-price-container></div>

              <form class="shop-the-look-modal__form" novalidate data-add-to-cart-form>
                <input type="hidden" name="id" value="${initialVariant ? this.escapeHtml(String(initialVariant.id)) : ''}" data-variant-id>

                ${optionsMarkup}

                <div class="shop-the-look-modal__quantity-group">
                  <label class="form__label" for="ShopTheLookQty-${this.escapeHtml(this.sectionId)}">
                    ${this.escapeHtml(quantityLabel)}
                  </label>
                  <div class="quantity">
                    <button class="quantity__button" name="minus" type="button" aria-label="Decrease quantity">
                      &minus;
                    </button>
                    <input
                      id="ShopTheLookQty-${this.escapeHtml(this.sectionId)}"
                      class="quantity__input"
                      type="number"
                      name="quantity"
                      min="1"
                      value="1"
                      data-quantity-input
                    >
                    <button class="quantity__button" name="plus" type="button" aria-label="Increase quantity">
                      +
                    </button>
                  </div>
                </div>

                <div class="shop-the-look-modal__actions">
                  <div class="shop-the-look-modal__form-message shop-the-look-modal__form-message--error hidden" role="alert" data-form-error>
                    ${this.errorIconTemplate ? this.errorIconTemplate.innerHTML : ''}
                    <span data-form-error-text></span>
                  </div>

                  <div class="shop-the-look-modal__form-message shop-the-look-modal__form-message--success hidden" role="status" aria-live="polite" data-form-success>
                    ${this.successIconTemplate ? this.successIconTemplate.innerHTML : ''}
                    <span data-form-success-text></span>
                  </div>

                  <button type="submit" name="add" class="shop-the-look-modal__submit button button--primary" data-submit-button>
                    <span data-submit-text></span>
                    ${this.spinnerIconTemplate ? this.spinnerIconTemplate.innerHTML : ''}
                  </button>
                </div>
              </form>

              <a href="${this.escapeHtml(productUrl)}" class="shop-the-look-modal__view-product link underlined-link">
                ${this.escapeHtml(viewProductLabel)}
              </a>
            </div>
          </div>
        `;

        this.bindProductFormEvents();
        this.updateVariantState(initialVariant);
        trapFocus(this, this.dialogElement);
      }

      normalizeOptions(product) {
        if (!Array.isArray(product.options)) return [];
        return product.options.map((option, index) => {
          if (typeof option === 'string') {
            const values = Array.from(
              new Set((product.variants || []).map((v) => v.options?.[index]).filter(Boolean))
            );
            return { name: option, values };
          }
          return {
            name: option.name,
            values: Array.isArray(option.values) ? option.values : [],
          };
        });
      }

      getInitialVariant(product) {
        const variants = product.variants || [];
        return variants.find((variant) => variant.available) || variants[0] || null;
      }

      bindProductFormEvents() {
        const form = this.bodyElement.querySelector('[data-add-to-cart-form]');
        const selects = this.bodyElement.querySelectorAll('[data-option-index]');
        const qtyInput = this.bodyElement.querySelector('[data-quantity-input]');
        const minusBtn = this.bodyElement.querySelector('.quantity__button[name="minus"]');
        const plusBtn = this.bodyElement.querySelector('.quantity__button[name="plus"]');

        selects.forEach((select) => {
          select.addEventListener('change', () => {
            const selectedOptions = Array.from(selects).map((el) => el.value);
            const matchedVariant = this.findVariantByOptions(selectedOptions);
            this.updateVariantState(matchedVariant);
          });
        });

        if (minusBtn && qtyInput) {
          minusBtn.addEventListener('click', () => {
            const current = parseInt(qtyInput.value, 10) || 1;
            qtyInput.value = String(Math.max(1, current - 1));
          });
        }

        if (plusBtn && qtyInput) {
          plusBtn.addEventListener('click', () => {
            const current = parseInt(qtyInput.value, 10) || 1;
            qtyInput.value = String(current + 1);
          });
        }

        if (form) {
          form.addEventListener('submit', (event) => this.handleAddToCart(event));
        }
      }

      findVariantByOptions(selectedOptions) {
        const variants = this.currentProduct?.variants || [];
        return (
          variants.find((variant) =>
            selectedOptions.every((value, idx) => variant.options?.[idx] === value)
          ) || null
        );
      }

      updateVariantState(variant) {
        const variantIdInput = this.bodyElement.querySelector('[data-variant-id]');
        const priceContainer = this.bodyElement.querySelector('[data-price-container]');
        const imageEl = this.bodyElement.querySelector('[data-product-image]');
        const submitBtn = this.bodyElement.querySelector('[data-submit-button]');
        const submitText = this.bodyElement.querySelector('[data-submit-text]');

        this.clearFormMessages();

        if (!variant) {
          if (variantIdInput) variantIdInput.value = '';
          if (submitBtn) submitBtn.setAttribute('disabled', 'disabled');
          if (submitText) submitText.textContent = window.variantStrings?.unavailable || 'Unavailable';
          if (priceContainer) priceContainer.innerHTML = '';
          return;
        }

        if (variantIdInput) {
          variantIdInput.value = String(variant.id);
        }

        if (priceContainer) {
          const priceHtml = `<span class="shop-the-look-modal__price">${this.escapeHtml(
            this.formatMoney(variant.price)
          )}</span>`;
          const compareHtml =
            variant.compare_at_price && variant.compare_at_price > variant.price
              ? `<span class="shop-the-look-modal__compare-price">${this.escapeHtml(
                  this.formatMoney(variant.compare_at_price)
                )}</span>`
              : '';
          priceContainer.innerHTML = `${priceHtml}${compareHtml}`;
        }

        if (imageEl && variant.featured_image?.src) {
          imageEl.src = this.getSizedImageUrl(variant.featured_image.src, 800);
        }

        if (submitBtn && submitText) {
          if (variant.available) {
            submitBtn.removeAttribute('disabled');
            submitBtn.removeAttribute('aria-disabled');
            submitText.textContent = window.variantStrings?.addToCart || 'Add to cart';
          } else {
            submitBtn.setAttribute('disabled', 'disabled');
            submitText.textContent = window.variantStrings?.soldOut || 'Sold out';
          }
        }
      }

      async handleAddToCart(event) {
        event.preventDefault();
        if (this.isSubmitting) return;

        const form = event.currentTarget;
        const submitBtn = form.querySelector('[data-submit-button]');
        const spinner = submitBtn?.querySelector('.loading__spinner');
        const variantId = form.querySelector('[data-variant-id]')?.value;
        const quantityInput = form.querySelector('[data-quantity-input]');
        const quantity = Math.max(1, parseInt(quantityInput?.value || '1', 10) || 1);

        if (!variantId || submitBtn?.disabled) return;

        this.isSubmitting = true;
        this.clearFormMessages();
        submitBtn.setAttribute('aria-disabled', 'true');
        submitBtn.classList.add('loading');
        spinner?.classList.remove('hidden');

        const cart = document.querySelector('cart-notification') || document.querySelector('cart-drawer');
        const sections = cart
          ? cart.getSectionsToRender().map((section) => section.id)
          : ['cart-icon-bubble'];

        const formData = new FormData();
        formData.append('id', variantId);
        formData.append('quantity', String(quantity));
        formData.append('sections', sections.join(','));
        formData.append('sections_url', window.location.pathname);

        const config = fetchConfig('javascript');
        config.headers['X-Requested-With'] = 'XMLHttpRequest';
        delete config.headers['Content-Type'];
        config.body = formData;

        try {
          const response = await fetch(`${window.routes.cart_add_url}`, config);
          const parsedState = await response.json();

          if (parsedState.status) {
            if (typeof publish === 'function' && typeof PUB_SUB_EVENTS !== 'undefined') {
              publish(PUB_SUB_EVENTS.cartError, {
                source: 'shop-the-look-modal',
                productVariantId: variantId,
                errors: parsedState.errors || parsedState.description,
                message: parsedState.message,
              });
            }
            this.showFormError(parsedState.description || parsedState.message || window.cartStrings?.error);
            return;
          }

          if (typeof publish === 'function' && typeof PUB_SUB_EVENTS !== 'undefined') {
            await publish(PUB_SUB_EVENTS.cartUpdate, {
              source: 'shop-the-look-modal',
              productVariantId: variantId,
              cartData: parsedState,
            });
          }

          if (cart) {
            cart.setActiveElement(this.currentOpener);
            document.body.addEventListener(
              'modalClosed',
              () => {
                setTimeout(() => {
                  cart.renderContents(parsedState);
                });
              },
              { once: true }
            );
            this.hide(true);
          } else {
            this.updateCartIconBubble(parsedState.sections?.['cart-icon-bubble']);
            this.showFormSuccess();
          }
        } catch (error) {
          this.showFormError(window.cartStrings?.error || 'There was an error while updating your cart.');
        } finally {
          this.isSubmitting = false;
          submitBtn.classList.remove('loading');
          submitBtn.removeAttribute('aria-disabled');
          spinner?.classList.add('hidden');
          if (cart && cart.classList.contains('is-empty')) {
            cart.classList.remove('is-empty');
          }
        }
      }

      updateCartIconBubble(sectionHtml) {
        if (!sectionHtml) return;
        const bubble = document.getElementById('cart-icon-bubble');
        if (!bubble) return;

        const parsedDoc = new DOMParser().parseFromString(sectionHtml, 'text/html');
        const nextBubble = parsedDoc.querySelector('#cart-icon-bubble') || parsedDoc.querySelector('.shopify-section');
        if (nextBubble) {
          bubble.innerHTML = nextBubble.innerHTML;
        }
      }

      clearFormMessages() {
        const errorBox = this.bodyElement?.querySelector('[data-form-error]');
        const successBox = this.bodyElement?.querySelector('[data-form-success]');
        if (errorBox) errorBox.classList.add('hidden');
        if (successBox) successBox.classList.add('hidden');
      }

      showFormError(message) {
        const errorBox = this.bodyElement?.querySelector('[data-form-error]');
        const errorText = this.bodyElement?.querySelector('[data-form-error-text]');
        if (!errorBox || !errorText) return;

        errorText.textContent = message;
        errorBox.classList.remove('hidden');
      }

      showFormSuccess() {
        const successBox = this.bodyElement?.querySelector('[data-form-success]');
        const successText = this.bodyElement?.querySelector('[data-form-success-text]');
        if (!successBox || !successText) return;

        const addedMessage = this.dataset.addedMessage || 'Added to cart';
        const viewCartLabel = this.dataset.viewCartLabel || 'View cart';
        const cartUrl = this.dataset.cartUrl || window.routes?.cart_url || '/cart';

        successText.innerHTML = `${this.escapeHtml(addedMessage)} &mdash; <a href="${this.escapeHtml(
          cartUrl
        )}" class="link underlined-link">${this.escapeHtml(viewCartLabel)}</a>`;
        successBox.classList.remove('hidden');
      }

      getSizedImageUrl(src, width) {
        if (!src) return '';
        try {
          const url = new URL(src, window.location.origin);
          url.searchParams.set('width', String(width));
          return url.toString();
        } catch (e) {
          return src;
        }
      }

      formatMoney(cents) {
        const format = this.dataset.moneyFormat || '${{amount}}';
        const numericCents = typeof cents === 'number' ? cents : parseInt(cents, 10) || 0;

        const formatWithDelimiters = (number, precision = 2, thousands = ',', decimal = '.') => {
          if (Number.isNaN(number) || number == null) return '0';
          const fixed = (number / 100.0).toFixed(precision);
          const parts = fixed.split('.');
          const dollars = parts[0].replace(/(\d)(?=(\d\d\d)+(?!\d))/g, `$1${thousands}`);
          const decimals = parts[1] ? `${decimal}${parts[1]}` : '';
          return `${dollars}${decimals}`;
        };

        return format.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, token) => {
          switch (token) {
            case 'amount':
              return formatWithDelimiters(numericCents, 2);
            case 'amount_no_decimals':
              return formatWithDelimiters(numericCents, 0);
            case 'amount_with_comma_separator':
              return formatWithDelimiters(numericCents, 2, '.', ',');
            case 'amount_no_decimals_with_comma_separator':
              return formatWithDelimiters(numericCents, 0, '.', ',');
            case 'amount_with_apostrophe_separator':
              return formatWithDelimiters(numericCents, 2, "'", '.');
            default:
              return formatWithDelimiters(numericCents, 2);
          }
        });
      }

      escapeHtml(str) {
        return String(str ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }
    }
  );
}
