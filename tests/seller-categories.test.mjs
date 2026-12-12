// Category lists come from the Super Admin's active categories, never from a list in the code (run `npm test`).
import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const api = await import('../dist/api.js');
const core = await import('../dist/api-core.js');

const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const PUBLIC = { categories: [{ slug: 'fruits', name: 'Fruits' }, { slug: 'fancy-items', name: 'Fancy Items' }, { slug: 'honey', name: 'Honey' }] };
/** Answers each path from `routes`; a path not listed can't be reached. */
const serve = (routes) => {
  globalThis.fetch = async (url) => {
    const path = new URL(url).pathname.replace('/api/v1/', '');
    if (!routes[path]) throw new TypeError('fetch failed');
    return reply(...routes[path]);
  };
};
const signIn = () => api.sellerSession.save({ access_token: 'a', refresh_token: 'r' });

test('signed out: the public list of active categories is used', async () => {
  api.sellerSession.clear();
  serve({ 'catalog/categories': [200, PUBLIC] });
  const list = await api.sellerCategories.list();
  assert.deepEqual(list.map((c) => [c.name, c.field_type]), [['Fruits', 'fresh_produce'], ['Fancy Items', 'crafts'], ['Honey', 'packaged_food']]);
});

test('signed in: the seller’s own list is used', async () => {
  signIn();
  serve({ 'seller/categories': [200, { items: [{ slug: 'oil', name: 'Oil' }] }], 'catalog/categories': [200, PUBLIC] });
  assert.deepEqual((await api.sellerCategories.list()).map((c) => c.name), ['Oil']);
});

test('when the seller’s list fails, switched-off categories don’t come back', async () => {
  signIn();
  for (const status of [403, 500]) {
    serve({ 'seller/categories': [status, { detail: 'x' }], 'catalog/categories': [200, PUBLIC] });
    assert.deepEqual((await api.sellerCategories.list()).map((c) => c.name), ['Fruits', 'Fancy Items', 'Honey'], String(status));
  }
  serve({});
  await assert.rejects(api.sellerCategories.list());
});

test('products in a switched-off category are hidden from the lists and the dashboard, not deleted', async () => {
  signIn();
  core._internal.getDb().sellers.push({ id: 's1', shopName: 'Test shop' });
  core._internal.setSession('s1', 'Test');
  api.forgetProductSync();
  const product = (id, title, category, sku) => ({
    id, title, description: '', category, images: [], is_active: true, price_paise: 10000, stock: 2,
    variants: [{ id: `${id}v`, label: '1 piece', sku, pack_size: 1, unit: 'piece', size: null, price_paise: 10000, mrp_paise: null, stock: 2, position: 0 }],
    admin_status: 'approved', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
  });
  const items = [product('11111111-1111-4111-8111-111111111111', 'Apple', 'Fruits', 'FRT-1'), product('22222222-2222-4222-8222-222222222222', 'Lip balm', 'Cosmetics', 'COS-1')];
  const low = (p) => ({ product_id: p.id, title: p.title, variant_label: null, stock: 2 });
  const dashboard = {
    range: { start: '2026-12-01', end: '2026-12-12', days: 12 }, revenue_paise: 0, revenue_prev_paise: 0, orders_prev_total: 0,
    orders: { total: 0, cancelled: 0, pending: 0 }, products: { live: 2, total: 2 }, low_stock: items.map(low), low_stock_threshold: 10,
    cancellation_rate: 0, net_earnings_paise: 0, net_earnings_prev_paise: 0, average_order_value_paise: 0, trends: { daily: [] },
  };
  const routes = { 'seller/me/products': [200, { items, total: 2 }], 'seller/analytics/dashboard': [200, dashboard] };
  const names = (list) => list.map((p) => p.name);

  serve({ ...routes, 'seller/categories': [200, { items: [{ slug: 'fruits', name: 'Fruits' }] }] });
  const { shown, hidden } = await api.splitProducts();
  assert.deepEqual([names(shown), names(hidden)], [['Apple'], ['Lip balm']]);
  const m = await api.getDashboard(30);
  assert.deepEqual([m.liveProducts, m.totalProducts, m.lowStock.map((l) => l.name)], [1, 1, ['Apple']]);

  // Switched on again: it shows again.
  serve({ ...routes, 'seller/categories': [200, { items: [{ slug: 'fruits', name: 'Fruits' }, { slug: 'cosmetics', name: 'Cosmetics' }] }] });
  assert.equal((await api.splitProducts()).hidden.length, 0);
  assert.equal((await api.getDashboard(30)).totalProducts, 2);
});

test('commission rates show for active categories only', async () => {
  signIn();
  const rates = { 'seller/earnings/commission-rules': [200, { items: [{ category: 'Fruits', rate_bp: 800 }, { category: 'Cosmetics', rate_bp: 800 }], default_rate_bp: 800 }] };
  const names = async () => (await api.getCommissionRules()).map((r) => r.category);
  serve({ ...rates, 'seller/categories': [200, { items: [{ slug: 'fruits', name: 'Fruits' }] }] });
  assert.deepEqual(await names(), ['Fruits']);
  serve(rates); // Categories can't be loaded: every rate shows.
  assert.deepEqual(await names(), ['Fruits', 'Cosmetics']);
});
