#!/usr/bin/env node
// End-to-end test of the POS sale flow against a running Medusa backend.
//
// Replays the same admin API calls the POS app makes for an in-store sale
// (pos/api/hooks/draft-orders.tsx: default customer -> draft order -> add items
// -> complete), then checks the resulting order, the inventory reservation and
// that a cash sale can be marked as paid. Exits non-zero on any failure.
//
// Usage: node scripts/pos-sale-e2e.mjs
// Env (optional): MEDUSA_URL, ADMIN_EMAIL, ADMIN_PASSWORD,
//                 REGION_ID, SALES_CHANNEL_ID, STOCK_LOCATION_ID (default: first of each)
//
// Note: creates real records (a guest customer, an order) in the target DB.

const BASE = process.env.MEDUSA_URL || 'http://localhost:9000';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@toystore.local';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'supersecret';
const GUEST_EMAIL = 'noreply+pos-guest@agilo.com'; // the POS's DRAFT_ORDER_DEFAULT_CUSTOMER_EMAIL
const QTY = 2;
let TOKEN;
const failures = [];

function check(cond, msg) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!cond) failures.push(msg);
}

async function call(method, path, body, query) {
  const url = new URL(path, BASE);
  if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
  const res = await fetch(url, {
    method,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  if (!res.ok) throw new Error(`${method} ${url.pathname} -> ${res.status}: ${JSON.stringify(json)}`);
  return json;
}

async function firstId(path, key, envValue) {
  if (envValue) return envValue;
  const r = await call('GET', path, undefined, { limit: 1, fields: 'id' });
  const id = r[key]?.[0]?.id;
  if (!id) throw new Error(`no ${key} found at ${path}; seed the backend first`);
  return id;
}

async function invLevel(invItemId, locationId) {
  const r = await call('GET', `/admin/inventory-items/${invItemId}/location-levels`, undefined, { location_id: locationId });
  const l = r.inventory_levels.find((x) => x.location_id === locationId);
  return l && { stocked: l.stocked_quantity, reserved: l.reserved_quantity, available: l.available_quantity };
}

const addr = (a, extra = {}) => a && {
  ...extra,
  address_1: a.address_1 ?? undefined, address_2: a.address_2 ?? undefined,
  postal_code: a.postal_code ?? undefined, city: a.city ?? undefined,
  province: a.province ?? undefined, country_code: a.country_code ?? undefined,
  phone: a.phone ?? undefined,
};

async function main() {
  TOKEN = (await call('POST', '/auth/user/emailpass', { email: ADMIN_EMAIL, password: ADMIN_PASSWORD })).token;
  check(!!TOKEN, `admin login (${ADMIN_EMAIL})`);

  const regionId = await firstId('/admin/regions', 'regions', process.env.REGION_ID);
  const salesChannelId = await firstId('/admin/sales-channels', 'sales_channels', process.env.SALES_CHANNEL_ID);
  const locationId = await firstId('/admin/stock-locations', 'stock_locations', process.env.STOCK_LOCATION_ID);
  console.log(`using region=${regionId} sales_channel=${salesChannelId} stock_location=${locationId}`);

  // Pick a stock-managed variant with enough available stock at the location.
  const { variants } = await call('GET', '/admin/product-variants', undefined, {
    limit: 50, fields: 'id,sku,manage_inventory,inventory_items.inventory_item_id',
  });
  let variant, invItemId, before;
  for (const v of variants) {
    const iid = v.inventory_items?.[0]?.inventory_item_id;
    if (!v.manage_inventory || !iid) continue;
    const lvl = await invLevel(iid, locationId);
    if (lvl && lvl.available >= QTY) { variant = v; invItemId = iid; before = lvl; break; }
  }
  if (!variant) throw new Error(`no variant with >= ${QTY} available at ${locationId}`);
  console.log(`variant ${variant.id} (${variant.sku}) before: ${JSON.stringify(before)}`);

  // --- POS flow (mirrors pos/api/hooks/draft-orders.tsx) ---
  const { stock_location: location } = await call('GET', `/admin/stock-locations/${locationId}`, undefined, { fields: '*address' });

  // useGetOrSetDefaultCustomer
  const cl = await call('GET', '/admin/customers', undefined, { email: GUEST_EMAIL, fields: 'id', limit: 1 });
  const customerId = cl.customers[0]?.id
    ?? (await call('POST', '/admin/customers', { email: GUEST_EMAIL }, { fields: 'id' })).customer.id;

  // useGetOrSetDraftOrderId
  const id = (await call('POST', '/admin/draft-orders', {
    region_id: regionId, sales_channel_id: salesChannelId, customer_id: customerId,
  })).draft_order.id;

  // useAddToDraftOrder
  await call('POST', `/admin/draft-orders/${id}/edit`);
  await call('POST', `/admin/draft-orders/${id}/edit/items`, { items: [{ quantity: QTY, variant_id: variant.id }] });
  await call('POST', `/admin/draft-orders/${id}/edit/confirm`);

  // useCompleteDraftOrder
  const { draft_order: d } = await call('GET', `/admin/draft-orders/${id}`, undefined, { fields: '+customer.addresses.*' });
  const billing = d.customer?.addresses?.find((a) => a.is_default_billing) ?? d.customer?.addresses?.[0];
  await call('POST', `/admin/draft-orders/${id}/edit`);
  await call('POST', `/admin/draft-orders/${id}`, {
    billing_address: addr(billing, { first_name: billing?.first_name ?? undefined, last_name: billing?.last_name ?? undefined }),
    shipping_address: addr(location?.address, { company: location?.name }),
  });
  await call('POST', `/admin/draft-orders/${id}/edit/confirm`);
  await call('POST', `/admin/draft-orders/${id}/convert-to-order`);
  await call('POST', `/admin/orders/${id}/complete`);

  // --- Checks ---
  const { order: o } = await call('GET', `/admin/orders/${id}`, undefined, {
    fields: 'id,display_id,status,is_draft_order,sales_channel_id,payment_status,tax_total,total,*items,*payment_collections',
  });
  console.log(`order #${o.display_id} ${o.id}: total=${o.total} tax_total=${o.tax_total}`);
  check(o.status === 'completed', `order status is completed (got ${o.status})`);
  check(o.is_draft_order === false, 'order is no longer a draft');
  check(o.sales_channel_id === salesChannelId, 'order is in the POS sales channel');
  check(o.items?.length === 1 && o.items[0].quantity === QTY && o.items[0].variant_id === variant.id, `order has ${QTY} x ${variant.sku}`);
  check(o.payment_status === 'not_paid', `POS leaves order unpaid (got ${o.payment_status}); the app has no payment step`);

  const after = await invLevel(invItemId, locationId);
  console.log(`inventory after: ${JSON.stringify(after)}`);
  check(after.reserved === before.reserved + QTY, `reserved went up by ${QTY} (${before.reserved} -> ${after.reserved})`);
  check(after.available === before.available - QTY, `available went down by ${QTY} (${before.available} -> ${after.available})`);

  // Cash sale: mark the order's payment collection as paid.
  const pc = o.payment_collections?.[0];
  check(!!pc, 'order has a payment collection');
  if (pc) {
    await call('POST', `/admin/payment-collections/${pc.id}/mark-as-paid`, { order_id: id });
    const { order: paid } = await call('GET', `/admin/orders/${id}`, undefined, { fields: 'id,payment_status' });
    check(paid.payment_status === 'captured', `mark-as-paid works for cash sales (payment_status=${paid.payment_status})`);
  }
}

main()
  .catch((e) => { failures.push(e.message); console.error('ERROR', e.message); })
  .finally(() => {
    console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nAll checks passed');
    process.exitCode = failures.length ? 1 : 0;
  });
