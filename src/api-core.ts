// Seller business rules (catalogue, inventory, orders, earnings, reviews).
//
// This module runs in two places: on the Node server, where it is the
// authoritative implementation behind /api/rpc, and in the browser as the
// stand-in backend for the static preview. See src/api.ts for the switch.
//
// Every function behaves like a call to the production backend would:
// it is async, it scopes every read and write to the signed-in seller
// (mirroring server-side ownership checks), it returns 404 rather than 403
// for other sellers' records so existence isn't leaked, and it never accepts
// client-supplied prices for orders, commissions, payout states or owner IDs.
//
// Data is held in memory and mirrored to localStorage only so the demo keeps
// its state across reloads. In production this module is replaced by HTTP
// calls; the UI does not need to change.

import { createSeed, createEmptySeed, buildLedgerEntry, DB_VERSION, SELLER_A, round2, type DB } from './data/seed.js';
import { canSellerTransition, slugify, SKU_RE, ACTIVE_STATUSES } from './lib.js';
import { categoryKind, isApparelSize, rupeesToPaise } from './catalog.js';
import type {
  AdjustmentReason,
  AppNotification,
  InventoryAdjustment,
  LedgerEntry,
  OrderStatus,
  PayoutRequest,
  Product,
  Review,
  Seller,
  SellerDocument,
  SellerStatus,
  Settlement,
  SubOrder,
  Variant,
} from './types.js';

const STORAGE_KEY = 'organic-seller-portal-db';
const DAY = 86_400_000;

import { ApiError } from './errors.js';
import { applyPortalMeta, hasPortalMeta, type PortalMeta } from './portal-meta.js';
export { ApiError };

// ---------- persistence ----------
function load(): DB {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        let parsed = JSON.parse(raw) as DB;
        if (parsed.version === DB_VERSION) return parsed;
        if (parsed.version === 4) parsed = migrateV4(parsed);
        if (parsed.version === 5) {
          // v5 → v6: the preview now ships with sample data. Saved data that has
          // business records is kept as-is; an empty dataset gets the samples.
          const hasData = parsed.products.length > 0 || parsed.orders.length > 0;
          if (hasData) return { ...parsed, version: DB_VERSION };
        }
      }
    }
  } catch {
    /* storage unavailable or corrupt: fall back to the sample dataset */
  }
  return createSeed();
}

/** v4 → v5: one seller status model (incomplete/pending/…); business data is kept. */
function migrateV4(old: DB): DB {
  const map: Record<string, SellerStatus> = { not_registered: 'incomplete', submitted: 'pending', under_review: 'pending' };
  for (const s of old.sellers) s.status = map[s.status as string] ?? s.status;
  old.version = 5;
  return old;
}

let db: DB = load();

function persist() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  } catch {
    /* ignore quota / privacy-mode errors; the in-memory copy stays authoritative */
  }
  listeners.forEach((l) => l());
}

const listeners = new Set<() => void>();
export function onDataChange(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ---------- session & simulation controls ----------
interface Session {
  sellerId: string;
  actorName: string;
}
let session: Session = { sellerId: SELLER_A, actorName: 'Ananya K.' };

export const sim = {
  latencyMs: typeof window === 'undefined' ? 0 : 280,
  failWrites: false,
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call<T>(fn: () => T, write = false): Promise<T> {
  if (sim.latencyMs) await sleep(sim.latencyMs * (0.6 + Math.random() * 0.8));
  if (write && sim.failWrites) throw new ApiError(503, 'Network error — your change was not saved. Check your connection and try again.');
  const result = fn();
  if (write) persist();
  // Return copies so UI code can never mutate the "server" state directly.
  return structuredClone(result);
}

const me = () => {
  const s = db.sellers.find((x) => x.id === session.sellerId);
  if (!s) throw new ApiError(401, 'Your session has expired. Please sign in again.');
  return s;
};

function requireApproved(action: string) {
  const s = me();
  if (s.status === 'suspended') throw new ApiError(403, `Your account is suspended, so you can’t ${action}. Contact seller support.`);
  if (s.status !== 'approved') throw new ApiError(403, `You can ${action} once your seller account is approved.`);
}

const uid = (p: string) => `${p}_${Math.random().toString(36).slice(2, 9)}`;
const nowIso = () => new Date().toISOString();

function notify(n: Omit<AppNotification, 'id' | 'sellerId' | 'at' | 'read'>, sellerId = session.sellerId) {
  db.notifications.unshift({ id: uid('n'), sellerId, at: nowIso(), read: false, ...n });
}

/** Prototype-only: switch which seller is "signed in" (used by isolation tests). */
export function _setSessionForTesting(sellerId: string, actorName = 'Test') {
  session = { sellerId, actorName };
}

/** Clear all business data (products, orders, earnings, reviews, …) for every seller. */
export function clearAllData() {
  db = createEmptySeed();
  session = { sellerId: SELLER_A, actorName: 'Ananya K.' };
  persist();
}

/** Load the sample dataset (used by tests and demos). */
export function resetDemoData() {
  db = createSeed();
  session = { sellerId: SELLER_A, actorName: 'Ananya K.' };
  persist();
}

// ---------- seller profile ----------
export const getSeller = () => call(() => me());

type EditableSeller = Pick<
  Seller,
  | 'shopName'
  | 'description'
  | 'pickupAddress'
  | 'serviceAreas'
  | 'workingHours'
  | 'holidays'
  | 'fulfilment'
  | 'notifications'
  | 'brandColor'
  | 'bannerTagline'
  | 'staff'
>;

export function updateSeller(patch: Partial<EditableSeller>) {
  return call(() => {
    const s = me();
    if (s.status === 'suspended') throw new ApiError(403, 'Your account is suspended. Settings are read-only.');
    const errors: Record<string, string> = {};
    if (patch.shopName !== undefined && patch.shopName.trim().length < 3) errors.shopName = 'Shop name must be at least 3 characters.';
    if (patch.pickupAddress !== undefined && patch.pickupAddress.trim().length < 10) errors.pickupAddress = 'Enter a complete pickup address.';
    if (patch.fulfilment && (patch.fulfilment.acceptWindowMins < 5 || patch.fulfilment.acceptWindowMins > 120))
      errors.acceptWindowMins = 'Acceptance window must be between 5 and 120 minutes.';
    if (Object.keys(errors).length) throw new ApiError(422, 'Please fix the highlighted fields.', errors);
    // Whitelist: only editable keys are applied, whatever the client sends.
    const allowed: (keyof EditableSeller)[] = ['shopName', 'description', 'pickupAddress', 'serviceAreas', 'workingHours', 'holidays', 'fulfilment', 'notifications', 'brandColor', 'bannerTagline', 'staff'];
    for (const k of allowed) if (patch[k] !== undefined) (s as unknown as Record<string, unknown>)[k] = patch[k];
    if (patch.shopName) s.slug = slugify(patch.shopName);
    return s;
  }, true);
}

/**
 * Hooks for trusted code only: the Node server and the in-browser stand-in
 * backend use these to keep this workspace in step with the seller's
 * application record, which is the source of truth for account status,
 * profile and documents. They are never reachable from the seller's browser
 * in server mode (the RPC endpoint only exposes an explicit allowlist).
 */
export const _internal = {
  getDb: () => db,
  replaceDb(next: DB) {
    db = next;
  },
  setSession(sellerId: string, actorName: string) {
    session = { sellerId, actorName };
  },
  findSeller: (sellerId: string) => db.sellers.find((x) => x.id === sellerId),
  upsertSeller(seller: Seller) {
    const i = db.sellers.findIndex((x) => x.id === seller.id);
    if (i >= 0) db.sellers[i] = seller;
    else db.sellers.push(seller);
  },
  replaceSellerDocuments(sellerId: string, docs: SellerDocument[]) {
    db.documents = [...db.documents.filter((d) => d.sellerId !== sellerId), ...docs];
  },
  notify(sellerId: string, n: Omit<AppNotification, 'id' | 'sellerId' | 'at' | 'read'>) {
    notify(n, sellerId);
  },
  persist,
};

// ---------- products ----------
export interface ProductFilter {
  q?: string;
  status?: string;
  category?: string;
  includeArchived?: boolean;
}

export function listProducts(f: ProductFilter = {}) {
  return call(() =>
    db.products
      .filter((p) => p.sellerId === session.sellerId)
      .filter((p) => (f.includeArchived ? true : !p.archived))
      .filter((p) => (f.status ? (f.status === 'archived' ? p.archived : p.status === f.status) : true))
      .filter((p) => (f.category ? p.category === f.category : true))
      .filter((p) => {
        if (!f.q) return true;
        const q = f.q.toLowerCase();
        return p.name.toLowerCase().includes(q) || p.variants.some((v) => v.sku.toLowerCase().includes(q));
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  );
}

function ownedProduct(id: string) {
  const p = db.products.find((x) => x.id === id && x.sellerId === session.sellerId);
  if (!p) throw new ApiError(404, 'Product not found.');
  return p;
}

export const getProduct = (id: string) => call(() => ownedProduct(id));

export type ProductInput = Omit<Product, 'id' | 'sellerId' | 'status' | 'archived' | 'updatedAt'> & { id?: string };

function validateProduct(input: ProductInput, submitting: boolean): Record<string, string> {
  const e: Record<string, string> = {};
  if (input.name.trim().length < 3) e.name = 'Name must be at least 3 characters.';
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(input.slug)) e.slug = 'Use lowercase letters, numbers and hyphens only.';
  else if (db.products.some((p) => p.slug === input.slug && p.sellerId === session.sellerId && p.id !== input.id)) e.slug = 'You already have a product with this slug.';
  if (!input.category) e.category = 'Choose a category.';
  else if (input.category === 'Others') {
    const own = (input.customCategory ?? '').trim();
    if (own.length < 2) e.customCategory = 'Type the category name, e.g. Honey.';
    else if (own.length > 40) e.customCategory = 'Keep it under 40 characters.';
  }
  if (input.variants.length === 0) e.variants = 'Add at least one variant.';
  const apparel = categoryKind(input.category) === 'apparel';
  // Origin, harvest and storage belong to produce (Spinach, Vegetables, Fruits, Organic Groceries) only.
  const produce = categoryKind(input.category) === 'produce';
  const skus = new Set<string>();
  const sizes = new Set<string>();
  input.variants.forEach((v, i) => {
    if (!v.label.trim()) e[`variant_${i}_label`] = 'Label is required.';
    if (!SKU_RE.test(v.sku)) e[`variant_${i}_sku`] = '3–32 chars: A–Z, 0–9, hyphen.';
    else if (skus.has(v.sku)) e[`variant_${i}_sku`] = 'Duplicate SKU.';
    else if (db.products.some((p) => p.sellerId === session.sellerId && p.id !== input.id && p.variants.some((x) => x.sku === v.sku))) e[`variant_${i}_sku`] = 'SKU used by another product.';
    skus.add(v.sku);
    if (apparel) {
      if (!isApparelSize(v.size)) e[`variant_${i}_size`] = 'Choose a size.';
      else if (sizes.has(v.size)) e[`variant_${i}_size`] = 'Each size can be listed once.';
      sizes.add(String(v.size));
    } else if (!(v.packSize > 0)) e[`variant_${i}_packSize`] = 'Must be > 0.';
    // Prices are sent to the backend as integer paise (K3), so they must convert exactly.
    if (!(v.price > 0)) e[`variant_${i}_price`] = 'Must be > 0.';
    else if (rupeesToPaise(v.price) === null) e[`variant_${i}_price`] = 'Use at most 2 decimal places, e.g. 349.50.';
    if (v.mrp !== undefined && rupeesToPaise(v.mrp) === null) e[`variant_${i}_mrp`] = 'Use at most 2 decimal places, e.g. 399.00.';
    else if (v.mrp !== undefined && v.mrp < v.price) e[`variant_${i}_mrp`] = 'MRP can’t be below price.';
    if (!Number.isInteger(v.stock) || v.stock < 0) e[`variant_${i}_stock`] = 'Whole number ≥ 0.';
  });
  if (!(input.minQty >= 1)) e.minQty = 'Minimum is 1.';
  if (input.maxQty < input.minQty) e.maxQty = 'Must be ≥ minimum quantity.';
  if (input.seasonality === 'seasonal' && input.seasonMonths.length === 0) e.seasonMonths = 'Pick the months this product is in season.';
  if (input.harvestDate && input.packedDate && input.packedDate < input.harvestDate) e.packedDate = 'Packed date can’t be before harvest date.';
  const today = new Date().toISOString().slice(0, 10);
  if (input.harvestDate && input.harvestDate > today) e.harvestDate = 'Harvest date can’t be in the future.';
  if (input.packedDate && input.packedDate > today) e.packedDate = 'Packed date can’t be in the future.';
  if (submitting) {
    if (input.description.trim().length < 20) e.description = 'Write at least 20 characters so customers know what they’re buying.';
    // Apparel and accessories have no origin, freshness or organic fields.
    // Origin, freshness and storage: every field is required to publish (drafts may be incomplete).
    if (produce && !input.origin.trim()) e.origin = 'Origin is required to publish.';
    if (produce && !input.harvestDate) e.harvestDate ??= 'Harvest date is required to publish.';
    if (produce && !input.packedDate) e.packedDate ??= 'Packed date is required to publish.';
    if (produce && !input.storage.trim()) e.storage = 'Storage guidance is required to publish.';
    if (apparel && input.organicClaim !== 'none') e.organicClaim = 'Organic claims apply to produce only.';
    else if (input.organicClaim !== 'none') {
      const cert = db.documents.find((d) => d.id === input.certificateId && d.sellerId === session.sellerId && d.type === 'organic_cert');
      if (!cert) e.certificateId = 'Link an organic document to make an organic claim.';
      else if (cert.expiresAt && cert.expiresAt < new Date().toISOString().slice(0, 10)) e.certificateId = 'This certificate has expired.';
    }
  }
  return e;
}

/**
 * Save a product. `submit` sends it for moderation; otherwise it is saved as a draft
 * (or, for an already-approved product, only non-moderated fields change).
 */
/** Throws the ApiError that saveProduct would, without saving anything. */
export function checkProduct(input: ProductInput, submit: boolean): void {
  const s = me();
  if (s.status === 'suspended') throw new ApiError(403, 'Your account is suspended. Listings are read-only.');
  if (submit && s.status !== 'approved') throw new ApiError(403, 'You can save drafts now, but listings can only be submitted for approval once your seller account is approved.');
  const errors = validateProduct(input, submit);
  if (Object.keys(errors).length) throw new ApiError(422, 'Please fix the highlighted fields.', errors);
}

export function saveProduct(input: ProductInput, submit: boolean) {
  return call(() => {
    checkProduct(input, submit);
    const s = me();

    let p = input.id ? ownedProduct(input.id) : undefined;
    const { id: _ignored, ...fields } = input;
    void _ignored;
    // Approved sellers publish straight to approved; live listings keep their status (and Available) when edited.
    const wasLive = !!p && (p.status === 'approved' || p.status === 'inactive');
    if (!p) {
      p = { ...fields, id: uid('p'), sellerId: s.id, status: 'draft', archived: false, updatedAt: nowIso() };
      db.products.unshift(p);
      for (const v of p.variants) if (v.stock > 0) logAdjustment(p, v, v.stock, 'restock', 'Opening stock');
    } else {
      // Stock is managed through the audited inventory endpoint, not the edit form.
      const stockById = new Map(p.variants.map((v) => [v.id, v.stock]));
      const variants = fields.variants.map((v) => ({ ...v, stock: stockById.get(v.id) ?? v.stock }));
      for (const v of variants) if (!stockById.has(v.id) && v.stock > 0) logAdjustment(p, v, v.stock, 'restock', 'Opening stock (new variant)');
      Object.assign(p, fields, { variants, updatedAt: nowIso() });
    }
    if (submit && !wasLive) {
      p.status = 'approved';
      p.available = true;
    } else if (!wasLive) {
      p.status = 'draft';
    }
    return p;
  }, true);
}

/** A product as GET /api/v1/seller/me/products returns it (prices in paise). */
export interface BackendCatalogProduct {
  id: string;
  title: string;
  description: string | null;
  category: string;
  price_paise: number;
  stock: number;
  images: string[];
  is_active: boolean;
  updated_at: string;
  /** The subcategory inside the category, when the seller chose one. */
  subcategory_slug?: string | null;
  /** The seller's own product ID, e.g. MTH0090. */
  product_code?: string | null;
  /** The portal's listing details saved on the backend; {} until a portal saves them. */
  portal?: PortalMeta;
  /** The Super Admin Portal's review (pending until approved; rejected with a reason; unlisted). */
  admin_status?: 'pending' | 'approved' | 'rejected';
  admin_listing?: 'listed' | 'unlisted';
  admin_rejection_reason?: string | null;
  variants: {
    label: string;
    sku: string;
    size: string | null;
    pack_size: string | number | null;
    unit: string | null;
    price_paise: number;
    mrp_paise: number | null;
    stock: number;
    /** Units held by open customer orders (the seller's own listing only). */
    reserved?: number;
  }[];
}

/**
 * Brings the seller's products saved on the backend (Neon) into this browser's list, so they show
 * on any device, address or after the browser's data is cleared. Matched by backendId: existing
 * products get the backend's name, description, category, photos and variants; missing ones are
 * added (active ones as pending review, inactive ones as drafts). Portal-only fields are kept.
 */
/** Copies the Super Admin's review from the backend onto the portal's product (left as is when not sent). */
function setReview(p: Product, b: BackendCatalogProduct) {
  if (!b.admin_status) return;
  p.review = {
    status: b.admin_status,
    listing: b.admin_listing ?? 'listed',
    ...(b.admin_rejection_reason ? { reason: b.admin_rejection_reason } : {}),
  };
}

export function syncBackendProducts(items: BackendCatalogProduct[]) {
  return call(() => {
    const s = me();
    let added = 0;
    for (const b of items) {
      const existing = db.products.find((p) => p.sellerId === s.id && p.backendId === b.id);
      const source = b.variants.length
        ? b.variants
        : [{ label: 'Standard', sku: '', size: null, pack_size: null, unit: null, price_paise: b.price_paise, mrp_paise: null, stock: b.stock }];
      const variants: Variant[] = source.map((v) => ({
        id: existing?.variants.find((x) => x.sku && x.sku === v.sku)?.id ?? uid('v'),
        label: v.label,
        sku: v.sku,
        packSize: v.pack_size == null ? 1 : Number(v.pack_size),
        unit: (v.unit ?? 'piece') as Variant['unit'],
        price: v.price_paise / 100,
        ...(v.mrp_paise != null ? { mrp: v.mrp_paise / 100 } : {}),
        stock: v.stock,
        reserved: 'reserved' in v ? v.reserved ?? 0 : 0,
        ...(v.size ? { size: v.size as Variant['size'] } : {}),
      }));
      if (existing) {
        // The backend decides whether the listing is live: published on another device or address
        // means live here too, and unpublished there means a draft here. Rejected, switched-off
        // (inactive) and archived listings keep their own status: the seller hid those on purpose,
        // and the backend is inactive because of that, not because the listing went back to draft.
        const hiddenBySeller = existing.archived || !existing.available;
        if (b.is_active && !hiddenBySeller && existing.status === 'draft') existing.status = 'approved';
        else if (!b.is_active && !hiddenBySeller && existing.status === 'approved') existing.status = 'draft';
        Object.assign(existing, {
          name: b.title,
          description: b.description ?? existing.description,
          category: b.category,
          subcategory: b.subcategory_slug ?? undefined,
          productCode: b.product_code ?? undefined,
          images: b.images,
          variants,
          updatedAt: b.updated_at > existing.updatedAt ? b.updated_at : existing.updatedAt,
        });
        // The backend's copy of the portal details wins: it's what every other device sees.
        if (hasPortalMeta(b.portal)) applyPortalMeta(existing, b.portal);
        setReview(existing, b);
      } else {
        db.products.unshift({
          id: uid('p'),
          sellerId: s.id,
          name: b.title,
          slug: slugify(b.title),
          description: b.description ?? '',
          category: b.category,
          ...(b.subcategory_slug ? { subcategory: b.subcategory_slug } : {}),
          ...(b.product_code ? { productCode: b.product_code } : {}),
          emoji: '📦',
          variants,
          origin: '',
          seasonality: 'year_round',
          seasonMonths: [],
          storage: '',
          organicClaim: 'none',
          status: b.is_active ? 'approved' : 'draft',
          available: true,
          minQty: 1,
          maxQty: 10,
          lowStockThreshold: 10,
          archived: false,
          updatedAt: b.updated_at,
          backendId: b.id,
          images: b.images,
        });
        if (hasPortalMeta(b.portal)) applyPortalMeta(db.products[0], b.portal);
        setReview(db.products[0]!, b);
        added += 1;
      }
    }
    // A product deleted on the backend (from another device, or by an admin) leaves this list too.
    const onBackend = new Set(items.map((b) => b.id));
    const before = db.products.length;
    db.products = db.products.filter((p) => p.sellerId !== s.id || !p.backendId || onBackend.has(p.backendId));
    if (db.products.length !== before) {
      const kept = new Set(db.products.map((p) => p.id));
      db.adjustments = db.adjustments.filter((a) => a.sellerId !== s.id || kept.has(a.productId));
    }
    return { synced: items.length, added, removed: before - db.products.length };
  }, true);
}

export function setProductAvailability(id: string, available: boolean) {
  return call(() => {
    requireApproved('change availability');
    const p = ownedProduct(id);
    if (available && p.status === 'inactive') p.status = 'approved';
    if (!available && p.status === 'approved') p.status = 'inactive';
    p.available = available;
    p.updatedAt = nowIso();
    return p;
  }, true);
}

export function archiveProduct(id: string, archived = true) {
  return call(() => {
    const p = ownedProduct(id);
    if (archived && db.orders.some((o) => o.sellerId === session.sellerId && ACTIVE_STATUSES.includes(o.status) && o.items.some((i) => i.productId === id)))
      throw new ApiError(409, 'This product is part of an active order. Archive it after those orders are fulfilled.');
    p.archived = archived;
    p.available = !archived && p.available;
    // Restored products come back switched off: an approved listing is Inactive until turned on again.
    if (!archived && !p.available && p.status === 'approved') p.status = 'inactive';
    p.updatedAt = nowIso();
    return p;
  }, true);
}

/** Removes an archived product from the portal for good (the backend copy is deleted first, by the caller). */
export function deleteProduct(id: string) {
  return call(() => {
    const p = ownedProduct(id);
    if (!p.archived) throw new ApiError(409, 'Archive the product before deleting it.');
    if (db.orders.some((o) => o.sellerId === session.sellerId && ACTIVE_STATUSES.includes(o.status) && o.items.some((i) => i.productId === id)))
      throw new ApiError(409, 'This product is part of an active order, so it can’t be deleted.');
    db.products = db.products.filter((x) => x !== p);
    db.adjustments = db.adjustments.filter((a) => a.productId !== id);
    return { deleted: true };
  }, true);
}

// ---------- inventory ----------
function logAdjustment(p: Product, v: Variant, delta: number, reason: AdjustmentReason, note: string) {
  const entry: InventoryAdjustment = {
    id: uid('adj'),
    sellerId: p.sellerId,
    productId: p.id,
    variantId: v.id,
    delta,
    resultingStock: v.stock,
    reason,
    note,
    actor: reason === 'order' || reason === 'order_cancelled' ? 'System' : session.actorName,
    at: nowIso(),
  };
  db.adjustments.unshift(entry);
  if (delta < 0 && v.stock <= p.lowStockThreshold && v.stock + -delta > p.lowStockThreshold)
    notify({ topic: 'low_stock', title: `Low stock: ${p.name} (${v.label})`, body: `${v.stock} left.`, link: '/seller/inventory?filter=low' }, p.sellerId);
}

export function adjustStock(productId: string, variantId: string, delta: number, reason: AdjustmentReason, note: string) {
  return call(() => {
    if (me().status === 'suspended') throw new ApiError(403, 'Your account is suspended. Inventory is read-only.');
    const p = ownedProduct(productId);
    const v = p.variants.find((x) => x.id === variantId);
    if (!v) throw new ApiError(404, 'Variant not found.');
    if (!Number.isInteger(delta) || delta === 0) throw new ApiError(422, 'Enter a whole-number change other than 0.', { delta: 'Enter a whole number other than 0.' });
    if (v.stock + delta < 0) throw new ApiError(422, `Stock can’t go below 0 (currently ${v.stock}).`, { delta: `Max decrease is ${v.stock}.` });
    // A restock or customer return only adds stock; damage only removes it (the backend checks the same).
    if (delta < 0 && (reason === 'restock' || reason === 'return')) throw new ApiError(422, 'A restock can only add stock. To remove stock, choose Damaged or Count correction.', { reason: 'To remove stock, choose Damaged or Count correction.' });
    if (delta > 0 && reason === 'damage') throw new ApiError(422, 'Damaged stock can only be removed. To add stock, choose Restock or Count correction.', { reason: 'To add stock, choose Restock or Count correction.' });
    if (['damage', 'correction'].includes(reason) && !note.trim()) throw new ApiError(422, 'Add a note explaining this adjustment.', { note: 'A note is required for damage and corrections.' });
    v.stock += delta;
    p.updatedAt = nowIso();
    logAdjustment(p, v, delta, reason, note.trim());
    return p;
  }, true);
}

export const listAdjustments = (productId?: string) =>
  call(() =>
    db.adjustments
      .filter((a) => a.sellerId === session.sellerId && (!productId || a.productId === productId))
      .sort((a, b) => b.at.localeCompare(a.at)),
  );

export function applyInventoryCsv(rows: { sku: string; stock: number; price?: number }[]) {
  return call(() => {
    if (me().status === 'suspended') throw new ApiError(403, 'Your account is suspended. Inventory is read-only.');
    let updated = 0;
    for (const r of rows) {
      for (const p of db.products) {
        if (p.sellerId !== session.sellerId) continue; // ownership re-checked server-side
        const v = p.variants.find((x) => x.sku === r.sku);
        if (!v) continue;
        const delta = r.stock - v.stock;
        if (delta !== 0) {
          v.stock = r.stock;
          logAdjustment(p, v, delta, 'csv_import', 'Bulk CSV update');
        }
        if (r.price !== undefined && r.price !== v.price) v.price = r.price;
        p.updatedAt = nowIso();
        updated++;
      }
    }
    return { updated };
  }, true);
}

// ---------- orders ----------
export interface OrderFilter {
  status?: string;
  q?: string;
}

export function listOrders(f: OrderFilter = {}) {
  return call(() =>
    db.orders
      .filter((o) => o.sellerId === session.sellerId)
      .filter((o) => {
        if (!f.status) return true;
        if (f.status === 'active') return ACTIVE_STATUSES.includes(o.status) && o.status !== 'awaiting_confirmation';
        if (f.status === 'issues') return ['cancelled', 'rejected', 'return_requested', 'returned'].includes(o.status);
        return o.status === f.status;
      })
      .filter((o) => (f.q ? o.id.toLowerCase().includes(f.q.toLowerCase()) || o.customer.firstName.toLowerCase().includes(f.q.toLowerCase()) : true))
      .map(redactOrder),
  );
}

/** Full delivery address is only needed (and shown) once the seller has accepted the order. */
function redactOrder(o: SubOrder): SubOrder {
  const revealed = !['awaiting_confirmation', 'rejected'].includes(o.status) && !['delivered', 'returned', 'cancelled'].includes(o.status);
  return revealed ? o : { ...o, customer: { ...o.customer, address: '— shown while the order is being fulfilled —', phoneMasked: '+91 •••••• ••••' } };
}

function ownedOrder(id: string) {
  const o = db.orders.find((x) => x.id === id && x.sellerId === session.sellerId);
  if (!o) throw new ApiError(404, 'Order not found.');
  return o;
}

export const getOrder = (id: string) => call(() => redactOrder(ownedOrder(id)));

function restock(o: SubOrder, reasonNote: string) {
  for (const it of o.items) {
    if (it.unavailable) continue;
    const p = db.products.find((x) => x.id === it.productId && x.sellerId === o.sellerId);
    const v = p?.variants.find((x) => x.id === it.variantId);
    if (p && v) {
      v.stock += it.qty;
      logAdjustment(p, v, it.qty, 'order_cancelled', `${o.id}: ${reasonNote}`);
    }
  }
}

export function transitionOrder(id: string, to: OrderStatus, note = '') {
  return call(() => {
    requireApproved('update orders');
    const o = ownedOrder(id);
    if (!canSellerTransition(o.status, to)) throw new ApiError(409, `This order is “${o.status.replace(/_/g, ' ')}” and can’t be moved to “${to.replace(/_/g, ' ')}”. It may have been updated elsewhere — refresh to see the latest state.`);
    if ((to === 'rejected' || to === 'cancelled') && !note.trim()) throw new ApiError(422, 'A reason is required.', { note: 'Tell the customer why.' });
    o.status = to;
    o.history.push({ status: to, at: nowIso(), actor: `${session.actorName} (seller)`, ...(note.trim() ? { note: note.trim() } : {}) });
    if (to === 'rejected' || to === 'cancelled') {
      o.reason = note.trim();
      restock(o, note.trim());
      // Refund is initiated by the payment workflow, not by the seller.
      if (o.paymentMethod === 'online') o.paymentStatus = 'refund_pending';
    }
    return redactOrder(o);
  }, true);
}

export function markItemUnavailable(id: string, sku: string) {
  return call(() => {
    requireApproved('update orders');
    const o = ownedOrder(id);
    if (!['awaiting_confirmation', 'accepted'].includes(o.status)) throw new ApiError(409, 'Items can only be marked unavailable before packing.');
    const it = o.items.find((i) => i.sku === sku);
    if (!it || it.unavailable) throw new ApiError(404, 'Item not found.');
    if (o.items.filter((i) => !i.unavailable).length === 1) throw new ApiError(409, 'This is the only remaining item — reject the order instead.');
    it.unavailable = true;
    const p = db.products.find((x) => x.id === it.productId && x.sellerId === o.sellerId);
    const v = p?.variants.find((x) => x.id === it.variantId);
    if (p && v) {
      v.stock += it.qty;
      logAdjustment(p, v, it.qty, 'order_cancelled', `${o.id}: item marked unavailable`);
    }
    o.history.push({ status: o.status, at: nowIso(), actor: `${session.actorName} (seller)`, note: `${it.name} (${it.variantLabel}) marked unavailable. Partial refund requested from the payment workflow.` });
    if (o.paymentMethod === 'online') o.paymentStatus = 'refund_pending';
    return redactOrder(o);
  }, true);
}

/** Prototype control standing in for checkout. Prices come from the catalogue, never from the client. */
export function _demoSimulateNewOrder() {
  return call(() => {
    const s = me();
    const live = db.products.filter((p) => p.sellerId === s.id && p.status === 'approved' && p.available && !p.archived && p.variants.some((v) => v.stock > 0));
    if (!live.length) throw new ApiError(409, 'You have no live, in-stock products, so customers can’t order.');
    const p = live[Math.floor(Math.random() * live.length)]!;
    const v = p.variants.find((x) => x.stock > 0)!;
    const qty = Math.min(v.stock, 1 + Math.floor(Math.random() * 2));
    v.stock -= qty;
    const n = 49000 + Math.floor(Math.random() * 900);
    const o: SubOrder = {
      id: `SO-${n}-GV`,
      parentOrderId: `ORD-${n}`,
      sellerId: s.id,
      placedAt: nowIso(),
      deliverySlot: '5–7 PM',
      customer: { firstName: 'Riya', area: s.serviceAreas[0] ?? 'Local', phoneMasked: '+91 •••••• 7781', address: 'Flat 304, Orchid Heights', instructions: 'Call on arrival' },
      items: [{ productId: p.id, variantId: v.id, name: p.name, variantLabel: v.label, sku: v.sku, qty, unitPrice: v.price }],
      discountAllocation: 0,
      deliveryAdjustment: 0,
      status: 'awaiting_confirmation',
      paymentStatus: 'paid',
      paymentMethod: 'online',
      history: [{ status: 'awaiting_confirmation', at: nowIso(), actor: 'Customer checkout' }],
      otherSellerCount: 1,
    };
    db.orders.unshift(o);
    logAdjustment(p, v, -qty, 'order', o.id);
    notify({ topic: 'new_order', title: `New order ${o.id}`, body: `${qty} × ${p.name} (${v.label}). Accept within ${s.fulfilment.acceptWindowMins} min.`, link: `/seller/orders/${o.id}` });
    return redactOrder(o);
  }, true);
}

/** Prototype control standing in for the delivery partner workflow. */
export function _demoAdvanceDelivery(id: string) {
  return call(() => {
    const o = ownedOrder(id);
    const next: Partial<Record<OrderStatus, OrderStatus>> = { packed: 'picked_up', ready_for_pickup: 'in_transit', picked_up: 'in_transit', in_transit: 'delivered' };
    const to = next[o.status];
    if (!to) throw new ApiError(409, 'The delivery partner can only pick up orders that are ready for pickup.');
    o.status = to;
    o.history.push({ status: to, at: nowIso(), actor: 'Delivery partner (simulated)' });
    if (to === 'delivered') {
      if (o.paymentMethod === 'cod') o.paymentStatus = 'paid';
      const rate = (cat: string) => db.commissionRules.find((c) => c.category === cat)?.ratePct ?? 8;
      db.ledger.unshift(buildLedgerEntry(o, db.products, rate, nowIso(), Date.now()));
    }
    return redactOrder(o);
  }, true);
}

// ---------- earnings & settlements ----------
export const getLedger = () => call(() => db.ledger.filter((l) => l.sellerId === session.sellerId).sort((a, b) => b.date.localeCompare(a.date)));
export const listSettlements = () => call(() => db.settlements.filter((s) => s.sellerId === session.sellerId));
export const listPayoutRequests = () => call(() => db.payoutRequests.filter((p) => p.sellerId === session.sellerId));
export const getCommissionRules = () => call(() => db.commissionRules);

export function requestPayout(amount: number) {
  return call(() => {
    const s = me();
    if (!s.payoutRequestsEnabled) throw new ApiError(403, 'Payout requests are not enabled for your account. Settlements run on the platform schedule.');
    requireApproved('request payouts');
    // Eligibility is computed server-side; the client only proposes an amount.
    const eligible = round2(db.ledger.filter((l) => l.sellerId === s.id && l.state === 'eligible' && !l.settlementId).reduce((sum, l) => sum + l.net, 0));
    const open = db.payoutRequests.filter((p) => p.sellerId === s.id && p.state === 'requested').reduce((sum, p) => sum + p.amount, 0);
    const available = round2(eligible - open);
    if (!(amount >= 500)) throw new ApiError(422, 'Minimum payout request is ₹500.', { amount: 'Minimum is ₹500.' });
    if (amount > available) throw new ApiError(422, `You can request up to ₹${available.toFixed(2)}.`, { amount: `Max ₹${available.toFixed(2)}.` });
    const pr: PayoutRequest = { id: `PR-${String(db.payoutRequests.length + 8).padStart(4, '0')}`, sellerId: s.id, amount: round2(amount), requestedAt: nowIso(), state: 'requested' };
    db.payoutRequests.unshift(pr);
    notify({ topic: 'settlement', title: 'Payout request submitted', body: `₹${pr.amount} is awaiting platform review.`, link: '/seller/settlements' });
    return pr;
  }, true);
}

// ---------- reviews ----------
export const listReviews = () => call(() => db.reviews.filter((r) => r.sellerId === session.sellerId).sort((a, b) => b.date.localeCompare(a.date)));

function ownedReview(id: string): Review {
  const r = db.reviews.find((x) => x.id === id && x.sellerId === session.sellerId);
  if (!r) throw new ApiError(404, 'Review not found.');
  return r;
}

export function replyToReview(id: string, body: string) {
  return call(() => {
    requireApproved('reply to reviews');
    const r = ownedReview(id);
    if (body.trim().length < 5) throw new ApiError(422, 'Reply is too short.', { body: 'Write at least 5 characters.' });
    if (body.length > 600) throw new ApiError(422, 'Reply is too long.', { body: 'Keep it under 600 characters.' });
    r.reply = { body: body.trim(), at: nowIso() };
    return r;
  }, true);
}

export function reportReview(id: string) {
  return call(() => {
    const r = ownedReview(id);
    r.reported = true;
    return r;
  }, true);
}

// ---------- documents ----------
export const listDocuments = () => call(() => db.documents.filter((d) => d.sellerId === session.sellerId));

// ---------- notifications ----------
export const listNotifications = () => call(() => db.notifications.filter((n) => n.sellerId === session.sellerId).sort((a, b) => b.at.localeCompare(a.at)));

export function markNotificationsRead(ids?: string[]) {
  return call(() => {
    for (const n of db.notifications) if (n.sellerId === session.sellerId && (!ids || ids.includes(n.id))) n.read = true;
    return true;
  }, true);
}

// ---------- dashboard ----------
export interface DashboardMetrics {
  range: { from: string; to: string; days: number };
  sales: number;
  salesPrev: number;
  orders: number;
  ordersPrev: number;
  liveProducts: number;
  totalProducts: number;
  lowStock: { productId: string; name: string; variant: string; stock: number; threshold: number }[];
  cancellations: number;
  cancellationRate: number;
  returns: number;
  rating: number | null;
  ratingCount: number;
  netEarnings: number;
  netEarningsPrev: number;
  /** Sales divided by the orders that count towards them (not cancelled or rejected). */
  averageOrderValue: number;
  series: { date: string; sales: number; orders: number }[];
  awaiting: number;
  certExpiringDays: number | null;
}

const orderValue = (o: SubOrder) => o.items.filter((i) => !i.unavailable).reduce((s, i) => s + i.qty * i.unitPrice, 0) - o.discountAllocation;

export function getDashboard(days: number) {
  return call((): DashboardMetrics => computeDashboard(db, session.sellerId, days, Date.now()));
}

export function computeDashboard(data: DB, sellerId: string, days: number, nowMs: number): DashboardMetrics {
  const end = nowMs;
  const start = end - days * DAY;
  const prevStart = start - days * DAY;
  const mine = data.orders.filter((o) => o.sellerId === sellerId);
  const inRange = (iso: string, a: number, b: number) => {
    const t = new Date(iso).getTime();
    return t >= a && t < b;
  };
  const cur = mine.filter((o) => inRange(o.placedAt, start, end));
  const prev = mine.filter((o) => inRange(o.placedAt, prevStart, start));
  const counted = (o: SubOrder) => !['cancelled', 'rejected'].includes(o.status);
  const sales = cur.filter(counted).reduce((s, o) => s + orderValue(o), 0);
  const salesPrev = prev.filter(counted).reduce((s, o) => s + orderValue(o), 0);
  const cancellations = cur.filter((o) => o.status === 'cancelled' || o.status === 'rejected').length;
  const returns = cur.filter((o) => o.status === 'return_requested' || o.status === 'returned').length;

  const products = data.products.filter((p) => p.sellerId === sellerId && !p.archived);
  const lowStock: DashboardMetrics['lowStock'] = [];
  for (const p of products) {
    if (p.status !== 'approved' && p.status !== 'inactive') continue;
    for (const v of p.variants) if (v.stock <= p.lowStockThreshold) lowStock.push({ productId: p.id, name: p.name, variant: v.label, stock: v.stock, threshold: p.lowStockThreshold });
  }
  lowStock.sort((a, b) => a.stock - b.stock);

  const reviews = data.reviews.filter((r) => r.sellerId === sellerId && inRange(r.date, start, end));
  const ledger = data.ledger.filter((l) => l.sellerId === sellerId);
  const netEarnings = round2(ledger.filter((l) => inRange(l.date, start, end)).reduce((s, l) => s + l.net, 0));
  const netEarningsPrev = round2(ledger.filter((l) => inRange(l.date, prevStart, start)).reduce((s, l) => s + l.net, 0));

  const series: DashboardMetrics['series'] = [];
  for (let d = days - 1; d >= 0; d--) {
    const a = new Date(end - d * DAY);
    a.setHours(0, 0, 0, 0);
    const b = a.getTime() + DAY;
    const dayOrders = mine.filter((o) => inRange(o.placedAt, a.getTime(), b));
    series.push({ date: a.toISOString(), sales: dayOrders.filter(counted).reduce((s, o) => s + orderValue(o), 0), orders: dayOrders.length });
  }

  const cert = data.documents
    .filter((d) => d.sellerId === sellerId && d.type === 'organic_cert' && d.status === 'approved' && d.expiresAt)
    .sort((a, b) => (b.expiresAt ?? '').localeCompare(a.expiresAt ?? ''))[0];
  const certExpiringDays = cert?.expiresAt ? Math.ceil((new Date(cert.expiresAt).getTime() - nowMs) / DAY) : null;

  return {
    range: { from: new Date(start).toISOString(), to: new Date(end).toISOString(), days },
    sales: round2(sales),
    salesPrev: round2(salesPrev),
    orders: cur.length,
    ordersPrev: prev.length,
    liveProducts: products.filter((p) => p.status === 'approved' && p.available).length,
    totalProducts: products.length,
    lowStock,
    cancellations,
    cancellationRate: cur.length ? cancellations / cur.length : 0,
    returns,
    rating: reviews.length ? round2(reviews.reduce((s, r) => s + r.rating, 0) / reviews.length) : null,
    ratingCount: reviews.length,
    netEarnings,
    netEarningsPrev,
    averageOrderValue: round2(cur.filter(counted).length ? sales / cur.filter(counted).length : 0),
    series,
    awaiting: mine.filter((o) => o.status === 'awaiting_confirmation').length,
    certExpiringDays,
  };
}

export type { LedgerEntry, Settlement };
