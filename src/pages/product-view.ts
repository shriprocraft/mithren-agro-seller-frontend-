// /seller/products/:id — a read-only view of one listing. Editing happens at /seller/products/:id/edit.

import type { Page } from '../router.js';
import { html, raw, on, type Raw } from '../ui/dom.js';
import { pageHeader, listingBadge, icon, emptyState, badge, callout } from '../ui/components.js';
import * as api from '../api.js';
import { money, fmtDate, listingState } from '../lib.js';
import { categoryKind, categoryLabel } from '../catalog.js';
import type { Product, Variant } from '../types.js';
import { DETAIL_FIELDS } from '../category-details.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ORGANIC_LABEL: Record<Product['organicClaim'], string> = {
  none: 'No organic claim',
  certified: 'Organic',
  in_conversion: 'In conversion',
};

/** Every product detail field by key, for labels and choice names (the category decides which are filled). */
const DETAIL_BY_KEY = new Map(Object.values(DETAIL_FIELDS).flat().reverse().map((f) => [f.key, f])); // first definition wins
const detailText = (key: string, value: string) => {
  const f = DETAIL_BY_KEY.get(key);
  if (f?.kind === 'date') return fmtDate(value);
  return f?.choices?.find((c) => c[0] === value)?.[1] ?? value;
};

const row = (label: string, value: string | Raw | undefined) => html`<div><dt>${label}</dt><dd>${value === '' || value === undefined ? '—' : value}</dd></div>`;

const PLURAL: Record<string, string> = { bunch: 'bunches', piece: 'pieces', box: 'boxes' };
/** What a variant is: a size for apparel, otherwise a pack such as "500 g", "1 kg", "500 ml", "1 L" or "12 pieces". */
const variantKind = (apparel: boolean, v: Variant) => {
  if (apparel) return v.size ?? '—';
  if (v.unit === 'g' || v.unit === 'kg' || v.unit === 'ml') return `${v.packSize} ${v.unit}`;
  if (v.unit === 'l') return `${v.packSize} L`;
  return `${v.packSize} ${v.packSize === 1 ? v.unit : (PLURAL[v.unit] ?? v.unit)}`;
};

const page: Page = async ({ root, params, seller }) => {
  let p: Product;
  try {
    p = await api.getProduct(params.id!);
  } catch (e) {
    if (e instanceof api.ApiError && e.status === 404) {
      root.innerHTML = emptyState('Product not found', 'It may have been deleted, or it belongs to a different seller account.', html`<a class="btn btn-primary" href="#/seller/products">Back to products</a>`).value;
      return;
    }
    throw e;
  }
  const readOnly = seller.status === 'suspended';
  const apparel = categoryKind(p.category) === 'apparel';
  const prices = p.variants.map((v) => v.price).filter((x) => x > 0);
  const lowest = prices.length ? Math.min(...prices) : 0;
  const highest = prices.length ? Math.max(...prices) : 0;
  const totalStock = p.variants.reduce((n, v) => n + v.stock, 0);
  const editHref = `#/seller/products/${encodeURIComponent(p.id)}/edit`;
  const photos = (p.images ?? []).map(api.imageUrl);

  const state = listingState(p);
  const status = html`${listingBadge(state)} ${p.available ? '' : badge('Hidden from customers', 'neutral')}`;
  // The Super Admin's review, explained.
  const review =
    state === 'pending'
      ? callout('info', 'Waiting for Mithren Agro to review', 'Customers will see this product once Mithren Agro approves it. You can still edit it meanwhile.')
      : state === 'rejected'
        ? callout('error', 'Rejected by Mithren Agro', `${p.review?.reason ? `Reason: ${p.review.reason}. ` : ''}Fix it and save: it goes back for review.`)
        : state === 'unlisted'
          ? callout('warn', 'Unlisted by Mithren Agro', 'Mithren Agro has taken this product off the storefront. Contact seller support to know more.')
          : '';
  const editButton = readOnly ? '' : html`<a class="btn btn-primary" href="${editHref}" data-action="edit-product">${icon('edit', 16)} Edit Product</a>`;

  root.innerHTML = html`
    ${pageHeader(p.name, `${categoryLabel(p)} · Last updated ${fmtDate(p.updatedAt, true)}`, html`${status}${editButton}`, { href: '/seller/products', label: 'Products' })}
    ${review}
    ${readOnly ? callout('error', 'Read-only', 'Your account is suspended, so listings can’t be edited.') : ''}

    <div class="grid-main product-view">
      <div class="stack">
        <section class="card">
          <h2 class="card-title">Images</h2>
          ${photos.length
            ? html`<div class="gallery">
                <figure class="gallery-main">
                  <img id="gallery-main" src="${photos[0]}" alt="${p.name}, photo 1 of ${photos.length}" />
                </figure>
                ${photos.length > 1
                  ? html`<ul class="gallery-thumbs" aria-label="All photos">
                      ${photos.map(
                        (src, i) => html`<li><button type="button" class="gallery-thumb ${i === 0 ? 'is-active' : ''}" data-photo="${i}" aria-label="Show photo ${i + 1}" aria-pressed="${String(i === 0)}">
                          <img src="${src}" alt="" />${i === 0 ? html`<span class="image-primary">Primary</span>` : ''}
                        </button></li>`,
                      )}
                    </ul>`
                  : ''}
              </div>`
            : html`<div class="product-view-image" role="img" aria-label="${p.name}: no photos yet, showing the fallback icon">
                <span aria-hidden="true">${p.emoji}</span>
              </div>
              <p class="muted small">No photos yet. ${readOnly ? '' : 'Add some with Edit Product; until then customers see this icon.'}</p>`}
        </section>

        <section class="card">
          <h2 class="card-title">Variants &amp; pricing</h2>
          ${p.variants.length
            ? html`<div class="table-wrap"><table class="table">
                <thead><tr>
                  <th scope="col">Variant</th>
                  <th scope="col">${apparel ? 'Size' : 'Pack'}</th>
                  <th scope="col">SKU</th>
                  <th scope="col" class="num">Price</th>
                  <th scope="col" class="num">MRP</th>
                  <th scope="col" class="num">Stock</th>
                </tr></thead>
                <tbody>
                  ${p.variants.map(
                    (v) => html`<tr>
                      <td>${v.label || '—'}</td>
                      <td>${variantKind(apparel, v)}</td>
                      <td class="mono small">${v.sku || '—'}</td>
                      <td class="num"><strong>${money(v.price)}</strong></td>
                      <td class="num">${v.mrp ? money(v.mrp) : '—'}</td>
                      <td class="num">${v.stock === 0 ? badge('Out of stock', 'red') : v.stock <= p.lowStockThreshold ? html`<span class="warn-text">${v.stock}</span>` : v.stock}</td>
                    </tr>`,
                  )}
                </tbody>
              </table></div>`
            : html`<p class="muted">No variants yet.</p>`}
          <dl class="kv kv-inline">
            ${row('Product ID', p.productCode ?? '')}
            ${row('Price', prices.length ? (lowest === highest ? money(lowest) : `${money(lowest)} – ${money(highest)}`) : '')}
            ${row('Total stock', String(totalStock))}
            ${row('Order quantity', `${p.minQty} to ${p.maxQty} per order`)}
            ${row('Low-stock alert at', String(p.lowStockThreshold))}
          </dl>
        </section>

        <section class="card">
          <h2 class="card-title">Description</h2>
          ${p.description.trim() ? html`<p class="pre-wrap">${p.description}</p>` : html`<p class="muted">No description yet.</p>`}
        </section>
      </div>

      <aside class="stack">
        <section class="card">
          <h2 class="card-title">Status</h2>
          <dl class="kv">
            ${row('Listing', raw(status.value))}
            ${row('Availability', p.available ? 'Shown to customers' : 'Hidden from customers')}
            ${row('Catalogue', p.backendId ? 'Saved to the catalogue' : 'Only in this portal')}
            ${row('URL slug', p.slug)}
          </dl>
        </section>

        ${Object.keys(p.details ?? {}).length
          ? html`<section class="card">
              <h2 class="card-title">${p.category} details</h2>
              <dl class="kv">${Object.entries(p.details ?? {}).map(([k, v]) => row(DETAIL_BY_KEY.get(k)?.label ?? k, detailText(k, v)))}</dl>
            </section>`
          : ''}
        ${apparel || categoryKind(p.category) !== 'produce'
          ? ''
          : html`<section class="card">
              <h2 class="card-title">Origin, freshness &amp; storage</h2>
              <dl class="kv">
                ${row('Origin', p.origin)}
                ${row('Season', p.seasonality === 'seasonal' ? (p.seasonMonths.length ? p.seasonMonths.map((m) => MONTHS[m - 1]).join(', ') : 'Seasonal') : 'Year-round')}
                ${row('Harvest date', p.harvestDate ? fmtDate(p.harvestDate) : '')}
                ${row('Packed date', p.packedDate ? fmtDate(p.packedDate) : '')}
                ${row('Storage', p.storage)}
              </dl>
            </section>
            <section class="card">
              <h2 class="card-title">Organic claim</h2>
              <p>${ORGANIC_LABEL[p.organicClaim]}</p>
            </section>`}

      </aside>
    </div>`.value;

  on(root, 'click', '[data-photo]', (_e, el) => {
    const i = Number(el.dataset.photo);
    const main = root.querySelector<HTMLImageElement>('#gallery-main');
    if (!main || !photos[i]) return;
    main.src = photos[i]!;
    main.alt = `${p.name}, photo ${i + 1} of ${photos.length}`;
    root.querySelectorAll<HTMLElement>('[data-photo]').forEach((b) => {
      const active = b === el;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
  });
};

export default page;
