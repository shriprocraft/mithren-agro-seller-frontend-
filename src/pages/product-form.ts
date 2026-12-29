// /seller/products/new and /seller/products/:id — create or edit a listing.

import type { Page } from '../router.js';
import { navigate } from '../router.js';
import { html, raw, on, $, $$, formValues } from '../ui/dom.js';
import { pageHeader, field, textarea, select, callout, productBadge, icon, showFieldErrors, badge, emptyState } from '../ui/components.js';
import { toast, confirmDialog } from '../ui/overlay.js';
import * as api from '../api.js';
import { slugify, money, fmtDate, timeAgo, UNIT_LABEL } from '../lib.js';
import { currentCategory } from '../data/seed.js';
import { DETAIL_FIELDS, detailErrors, keepDetails, type DetailField } from '../category-details.js';
import type { Product, Variant, Unit, OrganicClaim, SellerDocument } from '../types.js';
import { APPAREL_SIZES, categoryKind, generateSku, toBackendProduct, toBackendUpdate, type ApparelSize } from '../catalog.js';
import { portalMetaOf } from '../portal-meta.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const UNITS: Unit[] = ['g', 'kg', 'ml', 'l', 'bunch', 'piece', 'box'];
const EMOJIS = ['🥭', '🍌', '🍅', '🥬', '🥕', '🌿', '🌱', '🫛', '🍈', '🥑', '🍎', '🍊', '🍇', '🍓', '🥒', '🥦', '🧅', '🧄', '🥔', '🌽', '🫑', '🍆', '🌻', '👗', '👚', '👜', '💍', '🧣'];

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_MAX_COUNT = 6;

/**
 * A product photo. The first entry is the primary image. Picked files are uploaded straight away;
 * `path` is set once the server has stored them (or when the photo was saved earlier).
 */
interface PickedImage {
  id: string;
  /** What the tile shows: a local preview of a picked file, or the stored image. */
  url: string;
  name: string;
  file?: File;
  path?: string;
  state: 'uploading' | 'saved' | 'failed' | 'local';
  error?: string;
}

const blankProduct = (): Product => ({
  id: '',
  sellerId: '',
  name: '',
  slug: '',
  description: '',
  category: '',
  emoji: '🥬',
  variants: [{ id: 'v1', label: '', sku: '', packSize: 500, unit: 'g', price: 0, stock: 0 }],
  origin: '',
  seasonality: 'year_round',
  seasonMonths: [],
  storage: '',
  organicClaim: 'none',
  status: 'draft',
  available: true,
  minQty: 1,
  maxQty: 10,
  lowStockThreshold: 10,
  archived: false,
  updatedAt: new Date().toISOString(),
});

const readOnlyFor = (status: string) => status === 'suspended';

const page: Page = async ({ root, params, seller }) => {
  const isNew = !params.id;
  let product: Product;
  try {
    product = isNew ? blankProduct() : await api.getProduct(params.id!);
  } catch (e) {
    if (e instanceof api.ApiError && e.status === 404) {
      root.innerHTML = emptyState('Product not found', 'It may have been deleted, or it belongs to a different seller account.', html`<a class="btn btn-primary" href="#/seller/products">Back to products</a>`).value;
      return;
    }
    throw e;
  }
  // Unsaved changes from an earlier visit (a reload, cleared site data, another device) come back.
  const draftKey = (isNew ? 'new' : product.backendId ?? product.id).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'new';
  const draftOwner = seller.id || 'me';
  const restored = readOnlyFor(seller.status) ? null : await api.productDrafts.load(draftOwner, draftKey).catch(() => null);
  if (restored?.data.product) {
    const kept = { id: product.id, backendId: product.backendId, status: product.status, archived: product.archived, available: product.available, sellerId: product.sellerId, updatedAt: product.updatedAt };
    product = { ...product, ...(restored.data.product as Partial<Product>), ...kept };
  }
  // A product saved under a category name used before 18 Nov 2026 opens under its new name.
  product = { ...product, category: product.category ? currentCategory(product.category) : product.category };
  const docs = (await api.listDocuments()).filter((d) => d.type === 'organic_cert');
  // The Super Admin's categories: what each asks for, and whether this seller may sell in it yet.
  const cats = await api.sellerCategories.list().catch(() => [] as api.SellerCategoryView[]);
  const catOf = (name: string) => cats.find((c) => c.name === name);
  const fieldTypeOf = (name: string): api.CategoryFieldType => {
    const known = catOf(name)?.field_type;
    if (known) return known;
    const kind = categoryKind(name);
    return kind === 'apparel' ? 'apparel' : kind === 'produce' ? 'fresh_produce' : 'packaged_food';
  };
  const showsOrigin = (name: string) => categoryKind(name) === 'produce';
  const showsOrganic = (name: string) => ['fresh_produce', 'packaged_food'].includes(fieldTypeOf(name)) && categoryKind(name) !== 'apparel';
  let details: Record<string, string> = { ...(product.details ?? {}) };
  const approved = seller.status === 'approved';
  const readOnly = seller.status === 'suspended';
  let variants: Variant[] = structuredClone(product.variants);
  // Which option the customer preview shows: the one the seller last clicked or typed in.
  let previewIndex = 0;
  let slugTouched = !isNew || restored?.data.slugTouched === true;
  // SKUs are generated from category, name and size or pack until the seller types their own.
  // Saved variants keep their SKU, so an edit never renames stock that already exists.
  const skuManual = new Set(variants.filter((v) => !isNew && v.sku).map((v) => v.id));
  const takenSkus = new Set(
    (await api.listProducts({ includeArchived: true })).filter((p) => p.id !== product.id).flatMap((p) => p.variants.map((v) => v.sku)),
  );
  // Catalogue writes use the seller's server session (Bearer token); the server knows the seller.
  const onServer = () => api.sellerSession.isSignedIn();
  const NO_SERVER_SESSION = 'Connect your account to the Mithren server first: enter your password in the banner at the top of the page.';
  // Apparel and accessories are sold by size and have no organic or freshness fields.
  let apparel = categoryKind(product.category) === 'apparel';
  const variantHint = () =>
    apparel
      ? 'One variant per size, such as S, M, L or Free Size.'
      : 'Pack sizes such as 250 g, 500 g, 1 kg, a bunch or a box.';

  // The portal's details for the form as it is now (status, availability and archiving are set
  // separately, once the save decides them).
  const detailsOf = (input: api.ProductInput) => {
    const { status: _s, available: _a, archived: _r, ...details } = portalMetaOf({ ...product, ...input } as Product);
    void _s, void _a, void _r;
    return details;
  };

  // Category: the seller's categories from the Super Admin's list (all of them if none is chosen yet).
  // Locked ones are shown but can't be picked until their document is verified.
  const LOCK_TEXT: Record<api.CategoryLock, string> = {
    needs_document: 'document required',
    document_pending: 'under review',
    document_rejected: 'document not accepted',
    document_expired: 'document expired',
  };
  const categoryField = () => {
    const mine = cats.some((c) => c.chosen) ? cats.filter((c) => c.chosen || c.name === product.category) : cats;
    const names = mine.map((c) => c.name);
    const extra = product.category && !names.includes(product.category) ? [product.category] : [];
    const locked = mine.filter((c) => !c.open && c.name !== product.category);
    return html`<div class="field category-field">
      <label id="category-label" for="f_category">Category<span class="req" aria-hidden="true"> *</span></label>
      <select id="f_category" name="category" required aria-describedby="f_category_err f_category_hint">
        <option value="">Select category</option>
        ${mine.map((c) => {
          const off = !c.open && c.name !== product.category;
          return html`<option value="${c.name}" ${product.category === c.name ? raw('selected') : ''} ${off ? raw('disabled') : ''}>${c.name}${off && c.lock ? ` — ${LOCK_TEXT[c.lock]}` : ''}</option>`;
        })}
        ${extra.map((c) => html`<option value="${c}" selected>${c}</option>`)}
      </select>
      ${locked.length
        ? html`<p class="hint" id="f_category_hint">${locked.map((c) => c.name).join(', ')} ${locked.length === 1 ? 'becomes' : 'become'} available once your ${[...new Set(locked.map((c) => c.required_document_label))].join(' / ')} is verified. <a href="#/seller/documents">Manage documents</a></p>`
        : html`<p class="hint" id="f_category_hint">To sell in another category, add it in <a href="#/seller/store-settings">Store settings → Categories</a>.</p>`}
      <p class="field-error" id="f_category_err" hidden></p>
    </div>`;
  };

  const detailInput = (f: DetailField) => {
    const name = `details_${f.key}`;
    const value = details[f.key] ?? '';
    if (f.kind === 'long') return textarea({ name, label: f.label, required: f.required, value, rows: 2, placeholder: f.placeholder ?? '', hint: f.hint, attrs: `data-detail="${f.key}" maxlength="1500"` });
    if (f.kind === 'choice') return select({ name, label: f.label, required: f.required, value, placeholder: 'Select', options: f.choices ?? [], hint: f.hint, attrs: `data-detail="${f.key}"` });
    return field({ name, label: f.label, required: f.required, value, type: f.kind === 'date' ? 'date' : 'text', placeholder: f.placeholder ?? '', hint: f.hint, attrs: `data-detail="${f.key}" maxlength="200"` });
  };
  const renderDetails = (category: string) => {
    const box = $('#details-card', root);
    if (!box) return;
    const fields = DETAIL_FIELDS[fieldTypeOf(category)] ?? [];
    box.hidden = !category || fields.length === 0;
    box.innerHTML = fields.length
      ? html`<h2 class="card-title">${category} details</h2>
          <p class="muted small">Shown to customers on the product page. Fields marked <span class="req" aria-hidden="true">*</span> are required to publish.</p>
          <div class="details-grid">${fields.map(detailInput)}</div>`.value
      : '';
  };
  // Subcategory: the Super Admin's switched-on list for the chosen category, read from the server, so
  // one added in the Super Admin Portal shows here without a code change. Hidden when there are none.
  let subcategory = product.subcategory ?? '';
  let subOptions: api.SubcategoryView[] = [];
  let subState: 'none' | 'loading' | 'ready' | 'error' = 'none';
  let subRequest = 0;
  const renderSubcategory = () => {
    const box = $('#subcategory-box', root);
    if (!box) return;
    box.hidden = subState === 'none' || (subState === 'ready' && subOptions.length === 0);
    const label = html`<label for="f_subcategory">Subcategory<span class="req" aria-hidden="true"> *</span></label>`;
    if (subState === 'loading') {
      box.innerHTML = html`${label}
        <select id="f_subcategory" name="subcategory" disabled aria-describedby="f_subcategory_hint"><option>Loading subcategories…</option></select>
        <p class="hint" id="f_subcategory_hint" role="status">Loading subcategories…</p>`.value;
    } else if (subState === 'error') {
      box.innerHTML = html`${label}
        <p class="field-error" role="alert">Couldn’t load the subcategories. Check your connection and try again.</p>
        <button type="button" class="btn btn-sm" data-action="retry-subcategories">Try again</button>`.value;
    } else if (subState === 'ready' && subOptions.length) {
      box.innerHTML = html`${label}
        <select id="f_subcategory" name="subcategory" required aria-describedby="f_subcategory_err f_subcategory_hint">
          <option value="">Select subcategory</option>
          ${subOptions.map((o) => html`<option value="${o.slug}" ${o.slug === subcategory ? raw('selected') : ''}>${o.name}</option>`)}
        </select>
        <p class="hint" id="f_subcategory_hint">Customers find this product inside the subcategory you choose.</p>
        <p class="field-error" id="f_subcategory_err" hidden></p>`.value;
    } else {
      box.innerHTML = '';
    }
  };
  const loadSubcategories = async (categoryName: string) => {
    const slug = catOf(categoryName)?.slug;
    const ticket = ++subRequest;
    subOptions = [];
    subState = slug ? 'loading' : 'none';
    renderSubcategory();
    if (!slug) return;
    try {
      const list = await api.catalogSubcategories.list(slug);
      if (ticket !== subRequest) return; // the seller picked another category meanwhile
      subOptions = list;
      subState = 'ready';
      // A subcategory switched off since, or one from another category, can't be kept.
      if (!list.some((o) => o.slug === subcategory)) subcategory = '';
    } catch {
      if (ticket !== subRequest) return;
      subState = 'error';
    }
    renderSubcategory();
  };
  /** Publishing in a category that has subcategories needs one. */
  const subcategoryMissing = () => subState === 'ready' && subOptions.length > 0 && !subcategory;

  const readDetails = () => {
    for (const el of $$<HTMLInputElement>('[data-detail]', root)) details[el.dataset.detail!] = el.value;
    return keepDetails(fieldTypeOf(($('#f_category', root) as HTMLSelectElement | null)?.value ?? product.category), details);
  };

  const moderationInfo =
    product.status === 'approved' && !isNew
      ? callout('info', 'Editing a live listing', 'Your changes show to customers as soon as you save.')
      : '';

  root.innerHTML = html`
    ${pageHeader(isNew ? 'Add product' : product.name, isNew ? 'Fill in the details customers see. Save a draft any time.' : `Last updated ${fmtDate(product.updatedAt, true)}`, isNew ? undefined : productBadge(product.status), { href: '/seller/products', label: 'Products' })}
    ${!approved && !readOnly ? callout('warn', 'Drafts only until your account is approved', 'You can prepare listings now. Publishing unlocks once your seller account is approved.') : ''}
    ${readOnly ? callout('error', 'Read-only', 'Your account is suspended, so listings can’t be edited.') : ''}
    ${moderationInfo}
    ${restored?.data.product
      ? callout(
          'info',
          'Your unsaved changes are back',
          `We kept what you entered ${timeAgo(restored.updatedAt)}. Save when you're ready.`,
          html`<button type="button" class="btn btn-sm" data-action="discard-draft">Discard changes</button>`,
        )
      : ''}
    <form class="product-form" novalidate data-role="form">
      <div class="form-grid">
        <div class="form-main">
          <section class="card">
            <h2 class="card-title">Basics</h2>
            ${field({ name: 'name', label: 'Product name', value: product.name, required: true, placeholder: 'Enter the product name, e.g. Alphonso Mango', attrs: 'maxlength="80" autocomplete="off"' })}
            ${field({ name: 'productCode', label: 'Product ID', value: product.productCode ?? '', placeholder: 'e.g. MTH0601', hint: 'Your own code for this product, e.g. MTH0601. Each product needs a different one. Optional.', attrs: 'maxlength="32" autocomplete="off" autocapitalize="characters" spellcheck="false" pattern="[A-Za-z0-9][A-Za-z0-9\\-]{2,31}" title="3 to 32 letters, numbers or hyphens"' })}
            ${field({ name: 'slug', label: 'URL slug', value: product.slug, required: true, placeholder: 'product-name-in-lowercase', hint: 'Used in the storefront link. Lowercase letters, numbers and hyphens.', attrs: 'maxlength="80"' })}
            <div class="row-2">
              ${categoryField()}
              <div class="field">
                <label for="f_emoji">Fallback icon</label>
                <select id="f_emoji" name="emoji" class="emoji-select">${EMOJIS.map((e) => html`<option ${e === product.emoji ? 'selected' : ''}>${e}</option>`)}</select>
                <p class="hint">Shown wherever a product photo isn’t available.</p>
              </div>
            </div>
            <div class="field" id="subcategory-box" hidden></div>
            ${textarea({ name: 'description', label: 'Description', value: product.description, rows: 4, placeholder: 'Describe the variety, taste and how it is grown', hint: 'Variety, taste, how it’s grown. At least 20 characters to submit.', attrs: 'maxlength="1200"' })}
          </section>

          <section class="card" id="images-card" aria-labelledby="img-h">
            <div class="card-head"><h2 id="img-h" class="card-title">Product images</h2><span class="muted small" id="img-count" aria-live="polite"></span></div>
            <div class="image-drop" data-image-drop>
              <span class="file-drop-icon" aria-hidden="true">${icon('upload', 28)}</span>
              <strong>Upload product images</strong>
              <span class="muted small">Click to browse, or drag and drop</span>
              <span class="hint">PNG, JPG or WEBP · up to ${IMAGE_MAX_BYTES / 1048576} MB each · up to ${IMAGE_MAX_COUNT} images</span>
              <input type="file" id="f_images" accept="${IMAGE_TYPES.join(',')}" multiple aria-label="Upload product images" aria-describedby="f_images_err" />
            </div>
            <p class="field-error" id="f_images_err" hidden></p>
            <ul class="image-grid" id="image-grid" aria-label="Selected product images"></ul>
            <p class="hint">The first image is the primary image. Use “Make primary” to change it.</p>
            <p class="hint warn-text" id="img-note" hidden>${icon('alert', 14)} Photos are saved once your account is connected (see the banner at the top of the page).</p>
          </section>

          <section class="card">
            <div class="card-head"><h2 class="card-title">Variants &amp; pricing</h2><button type="button" class="btn btn-sm" data-action="add-variant">${icon('plus', 14)} Add variant</button></div>
            <p class="muted small"><span id="variant-hint">${variantHint()}</span> ${isNew ? 'Opening stock is recorded in the inventory log.' : 'Stock for existing variants is adjusted on the Inventory page so every change is audited.'}</p>
            <div id="variants"></div>
            <p class="field-error" id="f_variants_err" hidden></p>
            <div class="row-3">
              ${field({ name: 'minQty', label: 'Min order qty', required: true, type: 'number', value: product.minQty, placeholder: 'e.g. 1', attrs: 'min="1" step="1" inputmode="numeric"' })}
              ${field({ name: 'maxQty', label: 'Max order qty', required: true, type: 'number', value: product.maxQty, placeholder: 'e.g. 10', attrs: 'min="1" step="1" inputmode="numeric"' })}
              ${field({ name: 'lowStockThreshold', label: 'Low-stock alert at', type: 'number', value: product.lowStockThreshold, placeholder: 'e.g. 10', attrs: 'min="0" step="1" inputmode="numeric"' })}
            </div>
            <p class="muted small">Platform commission for this category is set by the marketplace and shown on your Earnings page. It can’t be changed here.</p>
          </section>

          <section class="card" id="origin-card" ${showsOrigin(product.category) ? '' : raw('hidden')}>
            <h2 class="card-title">Origin, freshness &amp; storage</h2>
            <p class="muted small">Customers rely on these details to judge freshness. Every field marked <span class="req" aria-hidden="true">*</span> is required to publish.</p>
            ${field({ name: 'origin', label: 'Origin', required: true, value: product.origin, placeholder: 'Enter the farm or region, e.g. Mulshi, Pune', hint: 'Farm or region where it is grown.' })}
            <fieldset class="field">
              <legend>Seasonality<span class="req" aria-hidden="true"> *</span></legend>
              <div class="radio-row">
                <label><input type="radio" name="seasonality" value="year_round" ${product.seasonality === 'year_round' ? 'checked' : ''}/> Available year-round</label>
                <label><input type="radio" name="seasonality" value="seasonal" ${product.seasonality === 'seasonal' ? 'checked' : ''}/> Seasonal</label>
              </div>
            </fieldset>
            <fieldset class="field" id="months-field" ${product.seasonality === 'seasonal' ? '' : raw('hidden')}>
              <legend>In-season months<span class="req" aria-hidden="true"> *</span></legend>
              <div class="chip-row" id="f_seasonMonths" tabindex="-1">
                ${MONTHS.map((m, i) => html`<label class="chip"><input type="checkbox" name="month" value="${i + 1}" ${product.seasonMonths.includes(i + 1) ? 'checked' : ''}/><span>${m}</span></label>`)}
              </div>
              <p class="field-error" id="f_seasonMonths_err" hidden></p>
            </fieldset>
            <div class="row-2">
              ${field({ name: 'harvestDate', label: 'Harvest date', type: 'date', required: true, value: product.harvestDate, hint: 'When it was harvested (or made). Shown to customers.', attrs: `max="${new Date().toISOString().slice(0, 10)}"` })}
              ${field({ name: 'packedDate', label: 'Packed date', type: 'date', required: true, value: product.packedDate, hint: 'On or after the harvest date.', attrs: `max="${new Date().toISOString().slice(0, 10)}"` })}
            </div>
            ${textarea({ name: 'storage', label: 'Storage guidance', required: true, value: product.storage, rows: 2, placeholder: 'Enter storage guidance, e.g. Refrigerate at 2–4 °C. Best within 3 days.', hint: 'How customers should store it, and how long it keeps.' })}
          </section>

          <section class="card" id="details-card" hidden></section>
        </div>

        <aside class="form-side">
          <section class="card" id="organic-card" ${showsOrganic(product.category) ? '' : raw('hidden')}>
            <h2 class="card-title">Organic claim</h2>
            <fieldset class="field">
              <legend class="sr-only">Organic claim</legend>
              <div class="radio-stack">
                ${(
                  [
                    ['none', 'No organic claim', 'Product is sold without an organic label.'],
                    ['certified', 'Organic', 'Requires a linked, verified organic document.'],
                    ['in_conversion', 'In conversion', 'Farm is transitioning; requires a document showing conversion status.'],
                  ] as [OrganicClaim, string, string][]
                ).map(([v, l, d]) => html`<label class="radio-card"><input type="radio" name="organicClaim" value="${v}" ${product.organicClaim === v ? 'checked' : ''}/><span><strong>${l}</strong><span class="muted small">${d}</span></span></label>`)}
              </div>
            </fieldset>
            <div id="cert-field" ${product.organicClaim === 'none' ? raw('hidden') : ''}>
              ${select({ name: 'certificateId', label: 'Organic document', value: product.certificateId, options: [['', docs.length ? 'Choose a document…' : 'No organic documents uploaded'], ...docs.map((d) => [d.id, certLabel(d)] as [string, string])] })}
              <div id="cert-status">${certStatus(docs.find((d) => d.id === product.certificateId))}</div>
              <a class="small link" href="#/seller/documents">Upload an organic document</a>
            </div>
          </section>

          <section class="card">
            <h2 class="card-title">Customer preview</h2>
            <div class="preview" id="preview"></div>
          </section>

          <div class="sticky-actions">
            <p class="form-error" role="alert" hidden id="form-error"></p>
            ${readOnly
              ? ''
              : html`<button type="submit" class="btn btn-primary btn-block" data-submit="submit" ${approved ? '' : raw('disabled aria-describedby="submit-why"')}>
                  ${isNew ? 'Publish Product' : product.status === 'approved' || product.status === 'inactive' ? 'Save changes' : 'Publish Product'}
                </button>
                ${approved ? '' : html`<p class="hint" id="submit-why">Available after account approval.</p>`}
                ${product.status === 'approved' || product.status === 'inactive' ? '' : html`<button type="submit" class="btn btn-block" data-submit="draft">Save draft</button>`}
                ${isNew ? '' : html`<button type="button" class="btn btn-block btn-danger-ghost" data-action="delete-product">Delete product</button>`}`}
          </div>
        </aside>
      </div>
    </form>`.value;

  const form = $('[data-role=form]', root) as HTMLFormElement;
  if (readOnly) $$('input,select,textarea,button[data-action]', form).forEach((el) => ((el as HTMLInputElement).disabled = true));

  const renderVariants = () => {
    $('#variants', root)!.innerHTML = html`<div class="variant-list">
      ${variants.map(
        (v, i) => html`<fieldset class="variant ${i === previewIndex ? 'is-previewed' : ''}" data-index="${i}">
          <legend>Variant ${i + 1}</legend>
          <div class="variant-grid">
            ${field({ name: `variant_${i}_label`, label: 'Label', required: true, value: v.label, placeholder: apparel ? 'e.g. Size M' : 'e.g. 500 g', attrs: `data-v="label" data-i="${i}"` })}
            ${field({ name: `variant_${i}_sku`, label: 'SKU', required: true, value: v.sku, placeholder: apparel ? 'e.g. APP-KURTI-M' : 'e.g. FRT-MANGO-500G', hint: skuManual.has(v.id) ? undefined : 'Filled in for you. You can change it.', attrs: `data-v="sku" data-i="${i}" autocapitalize="characters"` })}
            ${apparel
              ? select({ name: `variant_${i}_size`, label: 'Size', value: v.size ?? '', required: true, placeholder: 'Select size', options: APPAREL_SIZES.map((sz) => [sz, sz] as [string, string]), attrs: `data-v="size" data-i="${i}"` })
              : html`${field({ name: `variant_${i}_packSize`, label: 'Pack size', required: true, type: 'number', value: v.packSize, placeholder: 'Enter pack size', attrs: `data-v="packSize" data-i="${i}" min="0" step="any"` })}
                ${select({ name: `variant_${i}_unit`, label: 'Unit', required: true, value: v.unit, options: UNITS.map((u) => [u, UNIT_LABEL[u]] as [string, string]), attrs: `data-v="unit" data-i="${i}"` })}`}
            ${field({ name: `variant_${i}_price`, label: 'Selling price (₹)', required: true, type: 'number', value: v.price || '', placeholder: 'Enter selling price', attrs: `data-v="price" data-i="${i}" min="0" step="0.01" inputmode="decimal"` })}
            ${field({ name: `variant_${i}_mrp`, label: 'MRP (₹)', type: 'number', value: v.mrp ?? '', placeholder: 'Enter MRP', hint: 'Optional', attrs: `data-v="mrp" data-i="${i}" min="0" step="0.01" inputmode="decimal"` })}
            ${field({ name: `variant_${i}_stock`, label: isNew || !product.variants.some((x) => x.id === v.id) ? 'Opening stock' : 'Stock', required: isNew || !product.variants.some((x) => x.id === v.id), type: 'number', value: v.stock, placeholder: 'Enter stock quantity', disabled: !isNew && product.variants.some((x) => x.id === v.id), hint: !isNew && product.variants.some((x) => x.id === v.id) ? 'Change on Inventory page' : undefined, attrs: `data-v="stock" data-i="${i}" min="0" step="1" inputmode="numeric"` })}
          </div>
          ${variants.length > 1 && !readOnly ? html`<button type="button" class="btn btn-sm btn-danger-ghost" data-action="remove-variant" data-i="${i}">Remove variant</button>` : ''}
        </fieldset>`,
      )}</div>`.value;
  };

  /**
   * The Product ID box as saved: the typed code, or null when the seller emptied a code the product had.
   * Empty with no code before: left out, so a product never loses an ID it wasn't shown with.
   */
  const codeOf = (typed: string | undefined): string | null | undefined => {
    const code = (typed ?? '').trim().toUpperCase();
    if (code) return code;
    return product.productCode ? null : undefined;
  };
  const readForm = (): api.ProductInput => {
    const f = formValues(form);
    const months = $$<HTMLInputElement>('input[name=month]:checked', form).map((m) => Number(m.value));
    if (apparel) {
      // Hidden sections are not sent: no organic claim, origin, freshness or storage details.
      return {
        ...(isNew ? {} : { id: product.id }),
        ...(product.backendId ? { backendId: product.backendId } : {}),
        name: f.name?.trim() ?? '',
        slug: f.slug?.trim() ?? '',
        description: f.description ?? '',
        category: f.category ?? '',
        customCategory: undefined,
        subcategory: subcategory || undefined,
        productCode: codeOf(f.productCode),
        emoji: f.emoji ?? '👗',
        variants: variants.map((v) => ({ ...v, sku: v.sku.trim().toUpperCase(), packSize: 1, unit: 'piece' as Unit })),
        origin: '',
        seasonality: 'year_round',
        seasonMonths: [],
        storage: '',
        organicClaim: 'none',
        available: product.available,
        minQty: Number(f.minQty),
        maxQty: Number(f.maxQty),
        lowStockThreshold: Number(f.lowStockThreshold),
        details: readDetails(),
      } as api.ProductInput;
    }
    const organicShown = showsOrganic(f.category ?? '');
    return {
      ...(isNew ? {} : { id: product.id }),
      ...(product.backendId ? { backendId: product.backendId } : {}),
      name: f.name?.trim() ?? '',
      slug: f.slug?.trim() ?? '',
      description: f.description ?? '',
      category: f.category ?? '',
      customCategory: undefined,
      subcategory: subcategory || undefined,
      productCode: codeOf(f.productCode),
      emoji: f.emoji ?? '🥬',
      variants: variants.map(({ size: _size, ...v }) => ({ ...v, sku: v.sku.trim().toUpperCase() })),
      origin: f.origin ?? '',
      seasonality: (f.seasonality as Product['seasonality']) ?? 'year_round',
      seasonMonths: f.seasonality === 'seasonal' ? months : [],
      harvestDate: f.harvestDate || undefined,
      packedDate: f.packedDate || undefined,
      storage: f.storage ?? '',
      organicClaim: organicShown ? ((f.organicClaim as OrganicClaim) ?? 'none') : 'none',
      certificateId: organicShown && f.organicClaim !== 'none' ? f.certificateId || undefined : undefined,
      available: product.available,
      minQty: Number(f.minQty),
      maxQty: Number(f.maxQty),
      lowStockThreshold: Number(f.lowStockThreshold),
      details: readDetails(),
    } as api.ProductInput;
  };

  // ---------- product images ----------
  // Photos saved earlier come back from the stored paths; new ones are uploaded as they're picked.
  let images: PickedImage[] = (product.images ?? []).map((path, i) => ({
    id: `saved${i}`,
    url: api.imageUrl(path),
    name: path.split('/').pop() ?? `image ${i + 1}`,
    path,
    state: 'saved' as const,
  }));
  const canUpload = () => api.sellerSession.isSignedIn();
  /** A short reason for the tile. The server's message is kept for 4xx answers (type, size, shop). */
  const uploadError = (e: unknown): string => {
    if (!(e instanceof api.ApiError)) return 'Couldn’t reach the server. Retry.';
    if (e.status === 401) return 'Signed out. Sign in again.';
    if (e.status === 403) return 'Save your shop details first.';
    return e.message || 'Upload failed';
  };
  const imageError = (msg: string) => {
    const err = $('#f_images_err', root)!;
    err.textContent = msg;
    err.hidden = !msg;
    $('#f_images', root)?.setAttribute('aria-invalid', String(!!msg));
  };
  const stateLabel = (img: PickedImage) =>
    img.state === 'uploading'
      ? html`<span class="image-state">Uploading…</span>`
      : img.state === 'failed'
        ? html`<span class="image-state error-text">${img.error ?? 'Upload failed'}</span>`
        : img.state === 'local'
          ? canUpload()
            ? html`<span class="image-state">Preview (will save on submit)</span>`
            : html`<span class="image-state warn-text">Not saved</span>`
          : html`<span class="image-state is-saved">${icon('check', 12)} Saved</span>`;
  const renderImages = () => {
    $('#img-count', root)!.textContent = images.length ? `${images.length} of ${IMAGE_MAX_COUNT}` : '';
    // The sign-in warning is only for sellers without a server session; signed-in sellers' photos
    // are uploaded now or, at the latest, when the form is saved.
    $('#img-note', root)!.hidden = canUpload() || !images.some((x) => x.state === 'local');
    $('#image-grid', root)!.innerHTML = images
      .map(
        (img, i) => html`<li class="image-tile ${i === 0 ? 'is-primary' : ''} ${img.state === 'uploading' ? 'is-uploading' : ''} ${img.state === 'failed' ? 'is-failed' : ''}">
          <img src="${img.url}" alt="Product image ${i + 1}: ${img.name}" />
          ${i === 0 ? html`<span class="image-primary">Primary</span>` : ''}
          ${stateLabel(img)}
          <div class="image-actions">
            ${i === 0 || readOnly ? '' : html`<button type="button" class="btn btn-sm" data-action="primary-image" data-id="${img.id}">Make primary</button>`}
            ${img.state === 'failed' && !readOnly ? html`<button type="button" class="btn btn-sm" data-action="retry-image" data-id="${img.id}">Retry</button>` : ''}
            ${readOnly ? '' : html`<button type="button" class="btn btn-sm btn-danger-ghost" data-action="remove-image" data-id="${img.id}" aria-label="Remove image ${img.name}">${icon('close', 14)} Remove</button>`}
          </div>
        </li>`.value,
      )
      .join('');
    renderPreview();
  };
  const upload = async (img: PickedImage) => {
    if (!img.file) return;
    if (!canUpload()) {
      img.state = 'local';
      return renderImages();
    }
    img.state = 'uploading';
    delete img.error;
    renderImages();
    try {
      img.path = (await api.uploads.productImage(img.file)).path;
      img.state = 'saved';
    } catch (e) {
      img.state = 'failed';
      img.error = uploadError(e);
    }
    if (images.includes(img)) renderImages();
    // The uploaded photo is part of the unsaved form too.
    if (img.state === 'saved') keepDraft();
  };
  const addImages = (files: File[]) => {
    const problems: string[] = [];
    const added: PickedImage[] = [];
    for (const file of files) {
      if (images.length >= IMAGE_MAX_COUNT) {
        problems.push(`You can add up to ${IMAGE_MAX_COUNT} images.`);
        break;
      }
      if (!IMAGE_TYPES.includes(file.type)) problems.push(`${file.name}: use a PNG, JPG or WEBP image.`);
      else if (file.size > IMAGE_MAX_BYTES) problems.push(`${file.name}: images must be ${IMAGE_MAX_BYTES / 1048576} MB or smaller.`);
      else if (images.some((x) => x.file && x.file.name === file.name && x.file.size === file.size && x.file.lastModified === file.lastModified)) problems.push(`${file.name}: already added.`);
      else {
        const img: PickedImage = { id: `img${Date.now().toString(36)}${images.length}`, file, url: URL.createObjectURL(file), name: file.name, state: 'uploading' };
        images.push(img);
        added.push(img);
      }
    }
    imageError(problems.join(' '));
    renderImages();
    for (const img of added) void upload(img);
  };
  const releaseImages = () => images.forEach((x) => x.file && URL.revokeObjectURL(x.url));
  /** Uploads photos picked before the seller had a server session, now that there is one. */
  const uploadPending = async () => {
    if (!canUpload()) return;
    await Promise.all(images.filter((x) => x.state === 'local').map((x) => upload(x)));
  };
  /** Paths of the stored photos in display order, or an error if some aren't stored yet. */
  const imagePaths = (): string[] => {
    if (images.some((x) => x.state === 'uploading')) throw new api.ApiError(409, 'Wait for the photos to finish uploading.');
    if (images.some((x) => x.state === 'failed')) throw new api.ApiError(422, 'A photo didn’t upload. Retry or remove it, then save.', { images: 'Retry or remove the photos that didn’t upload.' });
    return images.filter((x) => x.path).map((x) => x.path!);
  };

  const renderPreview = () => {
    const p = readForm();
    if (previewIndex >= p.variants.length) previewIndex = Math.max(0, p.variants.length - 1);
    const v = p.variants[previewIndex];
    const cert = docs.find((d) => d.id === p.certificateId);
    const labelOk = p.organicClaim !== 'none' && cert?.status === 'approved' && (!cert.expiresAt || cert.expiresAt >= new Date().toISOString().slice(0, 10));
    $('#preview', root)!.innerHTML = html`
      <div class="preview-img" aria-hidden="${images[0] ? 'false' : 'true'}">${images[0] ? html`<img src="${images[0].url}" alt="Primary product image" />` : p.emoji}</div>
      <div class="preview-body">
        ${labelOk ? badge(p.organicClaim === 'certified' ? 'Organic' : 'In conversion', 'green') : p.organicClaim !== 'none' ? html`<span class="muted small" data-tip="The label shows once a verified, unexpired organic document is linked.">No organic label yet</span>` : ''}
        <strong>${p.name || 'Product name'}</strong>
        ${apparel ? '' : html`<span class="muted small">${p.origin || 'Origin'}</span>`}
        ${v ? html`<span>${v.price ? money(v.price) : '₹—'} ${v.mrp && v.mrp > v.price ? html`<s class="muted small">${money(v.mrp)}</s>` : ''} <span class="muted small">/ ${v.label || 'pack'}</span></span>` : ''}
        ${v ? html`<span class="small ${v.stock > 0 ? 'ok-text' : 'error-text'}">${v.stock > 0 ? 'In stock' : 'Out of stock'}</span>` : ''}
      </div>
      ${p.variants.length > 1
        ? html`<div class="preview-options" role="group" aria-label="Preview an option">
            ${p.variants.map(
              (o, i) => html`<button type="button" class="preview-option ${i === previewIndex ? 'active' : ''}" data-preview="${i}" aria-pressed="${i === previewIndex}">${o.label || (apparel ? o.size : '') || `Option ${i + 1}`}</button>`,
            )}
          </div>`
        : ''}`.value;
  };
  // Clicking or typing in an option shows it in the customer preview.
  const showInPreview = (i: number) => {
    if (i === previewIndex || Number.isNaN(i)) return;
    previewIndex = i;
    root.querySelectorAll('fieldset.variant').forEach((f) => f.classList.toggle('is-previewed', Number((f as HTMLElement).dataset.index) === i));
    renderPreview();
  };
  on(root, 'focusin', 'fieldset.variant', (_e, el) => showInPreview(Number(el.dataset.index)));
  on(root, 'click', 'fieldset.variant', (_e, el) => showInPreview(Number(el.dataset.index)));
  on(root, 'click', '[data-preview]', (_e, el) => {
    const i = Number(el.dataset.preview);
    showInPreview(i);
    (root.querySelector(`fieldset.variant[data-index="${i}"]`) as HTMLElement | null)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  renderVariants();
  renderDetails(product.category);
  void loadSubcategories(product.category);
  renderImages();

  // Connected from the banner while this form is open: upload the photos picked so far and clear
  // the "connect first" error, keeping everything typed in the form.
  const onConnected = () => {
    if (!root.isConnected) return window.removeEventListener(api.SESSION_CONNECTED_EVENT, onConnected);
    const errBox = $('#form-error', root);
    if (errBox?.textContent === NO_SERVER_SESSION) errBox.hidden = true;
    void Promise.all(images.filter((x) => x.state === 'local').map((x) => upload(x)));
    renderImages();
  };
  window.addEventListener(api.SESSION_CONNECTED_EVENT, onConnected);

  on(root, 'change', '#f_images', (_e, el) => {
    const input = el as HTMLInputElement;
    addImages(Array.from(input.files ?? []));
    input.value = ''; // allow picking the same file again after removing it
  });
  on(root, 'click', '[data-action=remove-image]', (_e, el) => {
    const gone = images.find((x) => x.id === el.dataset.id);
    if (gone?.file) URL.revokeObjectURL(gone.url);
    images = images.filter((x) => x !== gone);
    imageError('');
    renderImages();
  });
  on(root, 'click', '[data-action=retry-image]', (_e, el) => {
    const img = images.find((x) => x.id === el.dataset.id);
    if (img) void upload(img);
  });
  on(root, 'click', '[data-action=primary-image]', (_e, el) => {
    const pick = images.find((x) => x.id === el.dataset.id);
    if (pick) images = [pick, ...images.filter((x) => x !== pick)];
    renderImages();
  });
  const drop = $('[data-image-drop]', root)!;
  for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, () => drop.classList.add('is-over'));
  for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, () => drop.classList.remove('is-over'));

  /** Regenerates every SKU the seller hasn't typed, avoiding SKUs used elsewhere or by earlier variants. */
  const refreshSkus = () => {
    const category = ($('#f_category', root) as HTMLSelectElement).value;
    const name = ($('#f_name', root) as HTMLInputElement).value;
    const taken = new Set([...takenSkus, ...variants.filter((v) => skuManual.has(v.id)).map((v) => v.sku.trim().toUpperCase())]);
    variants.forEach((v, i) => {
      if (skuManual.has(v.id)) return;
      v.sku = category && name.trim() ? generateSku(category, name, v, taken) : '';
      taken.add(v.sku);
      const input = $(`#f_variant_${i}_sku`, root) as HTMLInputElement | null;
      if (input) input.value = v.sku;
    });
  };

  on(root, 'input', '[data-v]', (_e, el) => {
    const i = Number(el.dataset.i);
    const key = el.dataset.v as keyof Variant;
    const val = (el as HTMLInputElement).value;
    const v = variants[i]!;
    if (key === 'sku') {
      // Typing takes over; clearing the field hands it back to the generator.
      if (val.trim()) skuManual.add(v.id);
      else skuManual.delete(v.id);
    }
    if (key === 'packSize' || key === 'size' || (key === 'sku' && !val.trim())) queueMicrotask(refreshSkus);
    if (key === 'size') {
      if (val) v.size = val as ApparelSize;
      else delete v.size;
    } else if (key === 'packSize' || key === 'price' || key === 'stock') (v[key] as number) = val === '' ? 0 : Number(val);
    else if (key === 'mrp') {
      if (val === '') delete v.mrp;
      else v.mrp = Number(val);
    } else if (key === 'unit') v.unit = val as Unit;
    else (v[key] as string) = val;
    renderPreview();
  });
  on(root, 'change', '[data-v=unit]', (_e, el) => {
    variants[Number(el.dataset.i)]!.unit = (el as HTMLSelectElement).value as Unit;
    refreshSkus();
  });
  on(root, 'change', '[data-v=size]', (_e, el) => {
    const v = variants[Number(el.dataset.i)]!;
    const val = (el as HTMLSelectElement).value;
    if (val) v.size = val as ApparelSize;
    else delete v.size;
    refreshSkus();
    renderPreview();
  });
  // Show the fields that fit the chosen category.
  on(root, 'change', '#f_category', (_e, el) => {
    const name = (el as HTMLSelectElement).value;
    readDetails();
    renderDetails(name);
    $('#origin-card', root)!.hidden = !showsOrigin(name);
    $('#organic-card', root)!.hidden = !showsOrganic(name);
    const next = categoryKind(name) === 'apparel';
    if (next === apparel) return;
    apparel = next;
    $('#variant-hint', root)!.textContent = variantHint();
    for (const v of variants) {
      if (apparel) {
        v.unit = 'piece';
        v.packSize = 1;
      } else {
        delete v.size;
      }
    }
    renderVariants();
    refreshSkus();
    renderPreview();
  });
  on(root, 'change', '#f_category', () => refreshSkus());
  on(root, 'change', '#f_category', (_e, el) => void loadSubcategories((el as HTMLSelectElement).value));
  on(root, 'change', '#f_subcategory', (_e, el) => {
    subcategory = (el as HTMLSelectElement).value;
    if (!subcategory) return;
    // Clear only this field's error; others stay until they are fixed.
    el.removeAttribute('aria-invalid');
    el.closest('.field')?.classList.remove('has-error');
    const err = $('#f_subcategory_err', root);
    if (err) err.hidden = true;
  });
  on(root, 'click', '[data-action=retry-subcategories]', () =>
    void loadSubcategories(($('#f_category', root) as HTMLSelectElement | null)?.value ?? product.category),
  );
  on(root, 'click', '[data-action=add-variant]', () => {
    variants.push({ id: `v${Date.now().toString(36)}`, label: '', sku: '', packSize: 1, unit: apparel ? 'piece' : 'kg', price: 0, stock: 0 });
    renderVariants();
    refreshSkus();
    ($(`#f_variant_${variants.length - 1}_label`, root) as HTMLInputElement | null)?.focus();
  });
  on(root, 'click', '[data-action=remove-variant]', (_e, el) => {
    const [gone] = variants.splice(Number(el.dataset.i), 1);
    if (gone) skuManual.delete(gone.id);
    renderVariants();
    refreshSkus();
    renderPreview();
  });
  // ---------- autosave ----------
  // What's typed is kept (on the server and in this browser) shortly after each change, so a reload,
  // cleared site data or another device starts from where the seller left off.
  const snapshot = (): string | null => {
    try {
      const { id: _id, backendId: _bid, ...fields } = readForm() as api.ProductInput & { backendId?: string };
      void _id, void _bid;
      return JSON.stringify({ product: { ...fields, images: images.filter((x) => x.path).map((x) => x.path!) }, slugTouched });
    } catch {
      return null;
    }
  };
  const untouched = snapshot();
  let lastKept = restored?.data.product ? '' : untouched ?? '';
  let lastHere = lastKept;
  let keepTimer = 0;
  const keepDraft = () => {
    if (readOnly || !root.isConnected) return;
    // This browser keeps every change at once, so even an instant reload loses nothing.
    const now = snapshot();
    if (now && now !== lastHere && (now !== untouched || restored?.data.product)) {
      lastHere = now;
      api.productDrafts.keepHere(draftOwner, draftKey, JSON.parse(now));
    }
    // The server copy (for cleared site data and other devices) follows shortly after.
    window.clearTimeout(keepTimer);
    keepTimer = window.setTimeout(() => {
      if (!root.isConnected) return;
      const latest = snapshot();
      if (!latest || latest === lastKept) return;
      lastKept = latest;
      void api.productDrafts.save(draftKey, JSON.parse(latest)).catch(() => undefined);
    }, 800);
  };
  // Leaving or reloading the page keeps the very latest too.
  const keepOnLeave = () => keepDraft();
  window.addEventListener('pagehide', keepOnLeave);
  on(root, 'input', '[data-role=form]', keepDraft);
  on(root, 'change', '[data-role=form]', keepDraft);
  on(root, 'click', '[data-role=form] button', keepDraft);
  on(root, 'click', '[data-action=discard-draft]', async () => {
    window.clearTimeout(keepTimer);
    window.removeEventListener('pagehide', keepOnLeave);
    await api.productDrafts.forget(draftOwner, draftKey);
    lastKept = '';
    window.location.reload();
  });

  on(root, 'input', '#f_name', (_e, el) => {
    if (!slugTouched) ($('#f_slug', root) as HTMLInputElement).value = slugify((el as HTMLInputElement).value);
    refreshSkus();
  });
  on(root, 'input', '#f_slug', () => (slugTouched = true));
  on(root, 'input', 'input:not([data-v]),textarea', () => renderPreview());
  on(root, 'change', 'input[name=seasonality]', (_e, el) => {
    $('#months-field', root)!.hidden = (el as HTMLInputElement).value !== 'seasonal';
  });
  on(root, 'change', 'input[name=organicClaim]', (_e, el) => {
    $('#cert-field', root)!.hidden = (el as HTMLInputElement).value === 'none';
    renderPreview();
  });
  on(root, 'change', '#f_certificateId', (_e, el) => {
    $('#cert-status', root)!.innerHTML = certStatus(docs.find((d) => d.id === (el as HTMLSelectElement).value)).value;
    renderPreview();
  });
  on(root, 'change', '#f_emoji', () => renderPreview());

  let submitter: string = 'draft';
  on(root, 'click', '[data-submit]', (_e, el) => (submitter = el.dataset.submit!));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submit = submitter === 'submit';
    const btns = $$<HTMLButtonElement>('[data-submit]', form);
    btns.forEach((b) => (b.disabled = true));
    const errBox = $('#form-error', root)!;
    errBox.hidden = true;
    try {
      await uploadPending();
      const input = { ...readForm(), images: imagePaths() };
      // The FastAPI catalogue is written first, after the same checks as saving, so a listing the
      // portal would refuse never reaches it. Publish sends it active; Save draft sends it inactive.
      // A missing subcategory is shown together with the form's other errors.
      const subErr: Record<string, string> = submit && subcategoryMissing() ? { subcategory: 'Choose a subcategory.' } : {};
      if (submit) {
        const missing = detailErrors(fieldTypeOf(input.category), input.details ?? {});
        if (Object.keys(missing).length) throw new api.ApiError(422, 'Add the required details for this category.', { ...missing, ...subErr });
      }
      try {
        await api.checkProduct(input, submit);
      } catch (e) {
        if (e instanceof api.ApiError && e.status === 422 && subErr.subcategory) throw new api.ApiError(422, e.message, { ...e.fieldErrors, ...subErr });
        throw e;
      }
      if (subErr.subcategory) throw new api.ApiError(422, 'Choose a subcategory for this product.', subErr);
      const convert = <T>(build: () => T): T => {
        try {
          return build();
        } catch (e) {
          throw new api.ApiError(422, (e as Error).message);
        }
      };
      let synced = false;
      if (product.backendId) {
        if (!onServer()) throw new api.ApiError(401, NO_SERVER_SESSION);
        // The details go in the same request, so no other device ever sees the product without them.
        await api.products.update(product.backendId, { ...convert(() => toBackendUpdate(input, submit)), portal: detailsOf(input) });
        synced = true;
      } else if (onServer()) {
        // New products, and older ones saved before the catalogue existed, are created there.
        input.backendId = (await api.products.create({ ...convert(() => toBackendProduct(input, submit)), portal: { ...detailsOf(input), status: submit ? 'approved' : 'draft', available: true, archived: false } })).id;
        synced = true;
      } else if (isNew) {
        throw new api.ApiError(401, NO_SERVER_SESSION);
      }
      const saved = await api.saveProduct(input, submit);
      // The portal's details (origin, storage, order limits, status…) go to the backend too, so
      // every device shows this product the same.
      const backendId = saved.backendId ?? input.backendId;
      if (backendId && onServer()) {
        await api.products.setPortal(backendId, portalMetaOf(saved)).catch(() =>
          toast('Saved here, but its details didn’t reach the server. Save again to update your other devices.', 'error'),
        );
      }
      window.clearTimeout(keepTimer);
      window.removeEventListener('pagehide', keepOnLeave);
      await api.productDrafts.forget(draftOwner, draftKey);
      releaseImages();
      // Pick up the Super Admin's review status (pending for new and resubmitted products) at once.
      api.forgetProductSync();
      toast(
        isNew
          ? submit ? 'Product submitted. Customers see it once Mithren Agro approves it.' : 'Draft saved'
          : `${submit ? 'Changes saved' : 'Draft saved'}${synced ? '' : ' (this product isn’t in the catalogue)'}`,
      );
      navigate(`/seller/products/${saved.id}`, isNew);
    } catch (err) {
      const ae = err instanceof api.ApiError ? err : new api.ApiError(500, 'Something went wrong. Try again.');
      errBox.textContent = ae.message;
      errBox.hidden = false;
      if (ae.fieldErrors) showFieldErrors(form, ae.fieldErrors);
      // Form data stays in place, nothing is lost on failure.
      btns.forEach((b) => (b.disabled = b.dataset.submit === 'submit' && !approved));
    }
  });

  on(root, 'click', '[data-action=delete-product]', async (_e, el) => {
    const { ok } = await confirmDialog({
      title: 'Delete this product?',
      message: 'It is removed from the storefront and your product list. Its sales history and stock records are kept.',
      confirmLabel: 'Delete product',
      danger: true,
    });
    if (!ok) return;
    const btn = el as HTMLButtonElement;
    btn.disabled = true;
    const errBox = $('#form-error', root)!;
    errBox.hidden = true;
    try {
      if (product.backendId && !onServer()) throw new api.ApiError(401, NO_SERVER_SESSION);
      // The portal goes first: it refuses while orders for this product are still open.
      // The backend goes first: it refuses while the product is in an open order.
      if (product.backendId) {
        try {
          await api.products.archive(product.backendId);
        } catch (err) {
          // 404: already gone on the server, so archiving this browser's copy is all that's left.
          if (!(err instanceof api.ApiError) || err.status !== 404) throw err;
        }
      }
      await api.archiveProduct(product.id, true);
      window.clearTimeout(keepTimer);
      window.removeEventListener('pagehide', keepOnLeave);
      await api.productDrafts.forget(draftOwner, draftKey);
      releaseImages();
      toast('Product deleted');
      navigate('/seller/products', true);
    } catch (err) {
      const ae = err instanceof api.ApiError ? err : new api.ApiError(500, 'Something went wrong. Try again.');
      errBox.textContent = ae.message;
      errBox.hidden = false;
      btn.disabled = false;
    }
  });

  refreshSkus();
};

function certLabel(d: SellerDocument) {
  return `${d.certNumber ?? d.fileName}${d.status === 'approved' ? '' : d.status === 'pending' ? ' (awaiting review)' : ' (rejected)'}`;
}

function certStatus(d?: SellerDocument) {
  if (!d) return html``;
  const today = new Date().toISOString().slice(0, 10);
  if (d.status === 'pending') return html`<p class="small warn-text">${icon('alert', 14)} Not yet verified. The organic label stays hidden until a reviewer approves it.</p>`;
  if (d.status === 'rejected') return html`<p class="small error-text">${icon('alert', 14)} Rejected: ${d.reviewerNote ?? 'see Documents'}.</p>`;
  if (d.expiresAt && d.expiresAt < today) return html`<p class="small error-text">${icon('alert', 14)} Expired ${fmtDate(d.expiresAt)}.</p>`;
  return html`<p class="small ok-text">${icon('check', 14)} Verified · expires ${d.expiresAt ? fmtDate(d.expiresAt) : '—'}${d.certScope ? html`<br/><span class="muted">Scope: ${d.certScope}</span>` : ''}</p>`;
}

export default page;
