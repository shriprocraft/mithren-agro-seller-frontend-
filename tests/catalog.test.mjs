// Category-specific product rules and the K3 paise guard (run `npm test`).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../dist/api-core.js';
import { SELLER_A } from '../dist/data/seed.js';
import { categoryKind, rupeesToPaise, toBackendProduct, APPAREL_SIZES } from '../dist/catalog.js';

beforeEach(() => {
  api.resetDemoData();
  api._setSessionForTesting(SELLER_A, 'Seller A');
});

test('categories map to the right form', () => {
  assert.equal(categoryKind('Women Apparels'), 'apparel');
  assert.equal(categoryKind('Fancy Items'), 'apparel');
  for (const c of ['Spinach', 'Vegetables', 'Fruits', 'Organic Groceries']) assert.equal(categoryKind(c), 'produce', c);
  for (const c of ['Oil', 'Cosmetics', 'Fertilizers']) assert.equal(categoryKind(c), 'other', c);
  assert.deepEqual([...APPAREL_SIZES], ['S', 'M', 'L', 'XL', 'XXL', 'Free Size']);
});

test('rupees convert to whole paise exactly, or not at all', () => {
  assert.equal(rupeesToPaise(349), 34900);
  assert.equal(rupeesToPaise(349.5), 34950);
  assert.equal(rupeesToPaise(0.1 + 0.2), 30); // floating-point noise is not a third decimal
  assert.equal(rupeesToPaise(19.99), 1999);
  assert.equal(rupeesToPaise(12.345), null);
  assert.equal(rupeesToPaise(-1), null);
  assert.equal(rupeesToPaise(Number.NaN), null);
  assert.equal(rupeesToPaise(Infinity), null);
});

const kurti = (overrides = {}) => ({
  name: 'Cotton Kurti',
  slug: 'cotton-kurti',
  description: 'Hand block printed cotton kurti, breathable for summer.',
  category: 'Women Apparels',
  emoji: '👗',
  variants: [
    { id: 'v1', label: 'Size M', sku: 'GV-KRT-M', packSize: 1, unit: 'piece', size: 'M', price: 799, stock: 5 },
    { id: 'v2', label: 'Size L', sku: 'GV-KRT-L', packSize: 1, unit: 'piece', size: 'L', price: 799, stock: 3 },
  ],
  origin: '',
  seasonality: 'year_round',
  seasonMonths: [],
  storage: '',
  organicClaim: 'none',
  available: true,
  minQty: 1,
  maxQty: 5,
  lowStockThreshold: 2,
  ...overrides,
});

test('apparel can be submitted without origin, storage or organic details', async () => {
  const saved = await api.saveProduct(kurti(), true);

  assert.equal(saved.status, 'pending');
  assert.deepEqual(saved.variants.map((v) => v.size), ['M', 'L']);
});

test('apparel variants need a size, each listed once', async () => {
  const noSize = kurti({ variants: [{ ...kurti().variants[0], size: undefined }] });
  await assert.rejects(api.saveProduct(noSize, false), (e) => e.status === 422 && 'variant_0_size' in e.fieldErrors);

  const twice = kurti({ variants: [kurti().variants[0], { ...kurti().variants[1], size: 'M' }] });
  await assert.rejects(api.saveProduct(twice, false), (e) => e.status === 422 && 'variant_1_size' in e.fieldErrors);
});

test('apparel cannot carry an organic claim', async () => {
  await assert.rejects(api.saveProduct(kurti({ organicClaim: 'certified' }), true), (e) => e.status === 422 && 'organicClaim' in e.fieldErrors);
});

test('produce still requires origin and storage to submit', async () => {
  const mango = kurti({ name: 'Mango', slug: 'mango-test', category: 'Fruits', variants: [{ id: 'v1', label: '1 kg', sku: 'GV-MNG-T1', packSize: 1, unit: 'kg', price: 349, stock: 2 }] });
  await assert.rejects(api.saveProduct(mango, true), (e) => e.status === 422 && 'origin' in e.fieldErrors && 'storage' in e.fieldErrors);
});

test('prices with more than two decimals are rejected before reaching the backend', async () => {
  const bad = kurti({ variants: [{ ...kurti().variants[0], price: 799.995 }] });
  await assert.rejects(api.saveProduct(bad, false), (e) => e.status === 422 && /2 decimal/.test(e.fieldErrors.variant_0_price));
});

test('apparel maps to a backend body with sizes and integer paise', () => {
  const body = toBackendProduct(kurti({ variants: [{ ...kurti().variants[0], price: 799.5, mrp: 999 }] }), true);

  assert.deepEqual(body, {
    title: 'Cotton Kurti',
    description: 'Hand block printed cotton kurti, breathable for summer.',
    category: 'Women Apparels',
    variants: [{ label: 'Size M', sku: 'GV-KRT-M', size: 'M', price_paise: 79950, mrp_paise: 99900, stock: 5 }],
    images: [],
    is_active: true,
    subcategory_slug: null,
  });
});

test('produce maps pack size and unit, and drafts are sent inactive', () => {
  const mango = kurti({ name: ' Mango ', description: '  ', category: 'Fruits', variants: [{ id: 'v1', label: '1 kg', sku: 'gv-mng-1k', packSize: 1, unit: 'kg', size: 'M', price: 349, stock: 2 }] });

  const body = toBackendProduct(mango, false);

  assert.equal(body.title, 'Mango');
  assert.equal('description' in body, false);
  assert.equal(body.is_active, false);
  assert.equal(body.subcategory_slug, null);
  assert.deepEqual(body.variants, [{ label: '1 kg', sku: 'GV-MNG-1K', pack_size: 1, unit: 'kg', price_paise: 34900, stock: 2 }]);
});

test('a price that is not whole paise is refused, not rounded', () => {
  assert.throws(() => toBackendProduct(kurti({ variants: [{ ...kurti().variants[0], price: 799.999 }] }), true), /at most 2 decimals/);
});

// ---------- automatic SKUs and edit payloads ----------
import { generateSku, toBackendUpdate } from '../dist/catalog.js';

test('SKUs come from category, product name and size or pack', () => {
  assert.equal(generateSku('Women Apparels', 'Cotton Kurti', { size: 'M', packSize: 1, unit: 'piece' }), 'APP-KURTI-M');
  assert.equal(generateSku('Women Apparels', 'Cotton Kurti', { size: 'Free Size', packSize: 1, unit: 'piece' }), 'APP-KURTI-FS');
  assert.equal(generateSku('Fancy Items', 'Silk Scarf', { size: 'XXL', packSize: 1, unit: 'piece' }), 'FNC-SCARF-XXL');
  assert.equal(generateSku('Fruits', 'Alphonso Mango', { packSize: 500, unit: 'g' }), 'FRT-MANGO-500G');
  assert.equal(generateSku('Fruits', 'Alphonso Mango 1 kg', { packSize: 1.5, unit: 'kg' }), 'FRT-MANGO-1P5KG');
  assert.equal(generateSku('Spinach', 'Fresh Palak bunch', { packSize: 1, unit: 'bunch' }), 'SPN-PALAK-1BN');
  assert.equal(generateSku('Oil', '12 34', { packSize: 1, unit: 'box' }), 'OIL-ITEM-1BX');
  assert.equal(generateSku('Oil', 'Cold pressed groundnut 1 litre', { packSize: 1, unit: 'l' }), 'OIL-GROUNDNUT-1L');
  assert.equal(generateSku('Oil', 'Sesame 500 ml', { packSize: 500, unit: 'ml' }), 'OIL-SESAME-500ML');
});

test('generated SKUs avoid ones already in use and stay valid', () => {
  const taken = new Set(['APP-KURTI-M', 'APP-KURTI-M-2']);
  assert.equal(generateSku('Women Apparels', 'Cotton Kurti', { size: 'M', packSize: 1, unit: 'piece' }, taken), 'APP-KURTI-M-3');
  const long = generateSku('Organic Groceries', 'Supercalifragilisticexpialidocious', { packSize: 1234.567, unit: 'kg' });
  assert.match(long, /^[A-Z0-9][A-Z0-9-]{2,31}$/);
});

test('edit payloads send the photo list and clear an emptied description', () => {
  const body = toBackendUpdate(kurti({ description: '  ', images: ['/static/uploads/products/prod_a.png'] }), false);

  assert.deepEqual(body.images, ['/static/uploads/products/prod_a.png']);
  assert.equal(body.description, null);
  assert.equal(body.is_active, false);
  assert.equal(body.variants.length, 2);
});

test('product bodies never carry a seller id: the server takes it from the sign-in token', () => {
  assert.equal('seller_id' in toBackendProduct(kurti(), true), false);
  assert.equal('seller_id' in toBackendUpdate(kurti(), true), false);
});

test('uploaded photos are sent in display order, primary first', () => {
  const paths = ['/static/uploads/products/prod_2.png', '/static/uploads/products/prod_1.webp'];
  assert.deepEqual(toBackendProduct(kurti({ images: paths }), true).images, paths);
  assert.deepEqual(toBackendProduct(kurti(), true).images, []);
});

test('the chosen subcategory goes to the backend, and none sends null', () => {
  const base = { name: 'Ponni Rice', description: '', category: 'Organic Groceries', variants: [{ label: '1 kg', sku: 'ORG-RICE-1KG', packSize: 1, unit: 'kg', price: 80, stock: 5 }] };
  assert.equal(toBackendProduct({ ...base, subcategory: 'rice' }, true).subcategory_slug, 'rice');
  assert.equal(toBackendProduct(base, true).subcategory_slug, null);
  assert.equal(toBackendUpdate({ ...base, subcategory: 'rice' }, true).subcategory_slug, 'rice');
});

test('the product ID goes to the backend in capitals; emptied sends null; untouched is left out', () => {
  const base = { name: 'Ponni Rice', description: '', category: 'Organic Groceries', variants: [{ label: '1 kg', sku: 'ORG-RICE-1KG', packSize: 1, unit: 'kg', price: 80, stock: 5 }] };
  assert.equal(toBackendProduct({ ...base, productCode: ' mth0601 ' }, true).product_code, 'MTH0601');
  assert.equal(toBackendUpdate({ ...base, productCode: null }, true).product_code, null);
  assert.equal('product_code' in toBackendUpdate(base, true), false);
});
