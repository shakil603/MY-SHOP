'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../lib/vercel-api');

const envKeys = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'ADMIN_PASSWORD', 'SESSION_SECRET'];
const originalEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
const originalFetch = global.fetch;
// These in-memory records are test fixtures only; they are never written to Supabase.
const store = {
  products: [{ id: 'product-1', name: 'Fixture Product', price: '120', category: 'stationery', mediaKey: 'internal-storage-key' }],
  banners: [],
  messages: [{ id: 'message-1', product: 'Fixture Product', name: 'Fixture Customer', phone: '555-0100', msg: 'Test-only enquiry', time: '2026-01-01T00:00:00.000Z' }]
};

function response(body, status = 200) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function makeResponse() {
  return {
    statusCode: 200,
    headers: {},
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    end(body) { this.body = body; }
  };
}

async function invoke(method, url, { body = {}, headers = {} } = {}) {
  const req = { method, url, body, headers };
  const res = makeResponse();
  await handler(req, res);
  return { status: res.statusCode, headers: res.headers, body: JSON.parse(res.body) };
}

function mockSupabase({ failMediaDelete = false, failStore = false } = {}) {
  const requests = [];
  global.fetch = async (input, options = {}) => {
    const url = new URL(input);
    const method = options.method || 'GET';
    requests.push({ path: url.pathname, method, body: options.body });
    if (url.pathname === '/rest/v1/myshop_store') {
      if (failStore) return response({ message: 'column private_customer_secret does not exist' }, 400);
      return response([{ data: store }]);
    }
    if (url.pathname === '/storage/v1/bucket/myshop-media') return response({ id: 'myshop-media' });
    if (url.pathname === '/rest/v1/rpc/myshop_mutate') return response({ data: store, removed: { mediaKey: 'old-image.jpg' } });
    if (url.pathname.startsWith('/storage/v1/object/')) {
      if (method === 'DELETE' && failMediaDelete) return response({ message: 'storage unavailable' }, 503);
      return response({ ok: true });
    }
    return response({ message: 'Unexpected mocked Supabase request' }, 404);
  };
  return requests;
}

test.beforeEach(() => {
  process.env.SUPABASE_URL = 'https://supabase.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  process.env.ADMIN_PASSWORD = 'test-admin-password';
  process.env.SESSION_SECRET = 'test-session-secret-at-least-for-unit-tests';
});

test.afterEach(() => {
  global.fetch = originalFetch;
  for (const key of envKeys) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

test('health checks the database and media bucket', async () => {
  const requests = mockSupabase();
  const result = await invoke('GET', '/api/health');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true, database: 'supabase-postgres', media: 'supabase-storage' });
  assert.deepEqual(requests.map(item => item.path), ['/rest/v1/myshop_store', '/storage/v1/bucket/myshop-media']);
});

test('Supabase database errors do not leak internal schema details to public API responses', async () => {
  mockSupabase({ failStore: true });
  const result = await invoke('GET', '/api/store');
  assert.equal(result.status, 502);
  assert.deepEqual(result.body, { error: 'Could not connect to Supabase.' });
  assert.equal(JSON.stringify(result.body).includes('private_customer_secret'), false);
});

test('public store response does not expose customer enquiries', async () => {
  mockSupabase();
  const result = await invoke('GET', '/api/store');
  assert.equal(result.status, 200);
  assert.equal(result.body.products.length, 1);
  assert.equal(Object.hasOwn(result.body.products[0], 'mediaKey'), false);
  assert.deepEqual(result.body.banners, []);
  assert.equal(Object.hasOwn(result.body, 'messages'), false);
});

test('malformed JSON values receive a client error instead of a server exception', async () => {
  const result = await invoke('POST', '/api/admin/login', { body: null });
  assert.equal(result.status, 400);
  assert.deepEqual(result.body, { error: 'The request body must be a JSON object.' });
});

test('admin routes reject unauthenticated requests', async () => {
  const requests = mockSupabase();
  const result = await invoke('GET', '/api/admin/messages');
  assert.equal(result.status, 401);
  assert.deepEqual(result.body, { error: 'Admin sign-in required.' });
  assert.equal(requests.length, 0);
});

test('admin login validates the password and grants access only with a signed token', async () => {
  const requests = mockSupabase();
  const rejected = await invoke('POST', '/api/admin/login', { body: { password: 'wrong' } });
  assert.equal(rejected.status, 401);

  const login = await invoke('POST', '/api/admin/login', { body: { password: 'test-admin-password' } });
  assert.equal(login.status, 200);
  assert.equal(typeof login.body.token, 'string');
  const messages = await invoke('GET', '/api/admin/messages', { headers: { authorization: `Bearer ${login.body.token}` } });
  assert.equal(messages.status, 200);
  assert.equal(messages.body.messages[0].name, 'Fixture Customer');
  assert.equal(requests.filter(item => item.path === '/rest/v1/myshop_store').length, 1);
});

test('order endpoint validates required fields and stores valid enquiries', async () => {
  const requests = mockSupabase();
  const invalid = await invoke('POST', '/api/orders', { body: { name: '', phone: '', productId: '' } });
  assert.equal(invalid.status, 400);
  assert.equal(requests.length, 0);

  const created = await invoke('POST', '/api/orders', {
    body: { name: 'Alex', phone: '555-0101', productId: 'product-1', message: 'Call me' }
  });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body, { ok: true });
  assert.equal(requests.filter(item => item.path === '/rest/v1/rpc/myshop_mutate').length, 1);
});

test('deleting a banner/product/message uses the authenticated mutation route', async () => {
  const requests = mockSupabase();
  const login = await invoke('POST', '/api/admin/login', { body: { password: 'test-admin-password' } });
  const result = await invoke('DELETE', '/api/admin/products/product-1', {
    headers: { authorization: `Bearer ${login.body.token}` }
  });
  assert.equal(result.status, 200);
  const mutation = requests.find(item => item.path === '/rest/v1/rpc/myshop_mutate');
  assert.equal(JSON.parse(mutation.body).op, 'delete_product');
  assert.equal(requests.some(item => item.path === '/storage/v1/object/myshop-media' && item.method === 'DELETE'), true);
});

test('deleting a database record reports failed media cleanup without falsely restoring the record', async () => {
  mockSupabase({ failMediaDelete: true });
  const login = await invoke('POST', '/api/admin/login', { body: { password: 'test-admin-password' } });
  const result = await invoke('DELETE', '/api/admin/products/product-1', {
    headers: { authorization: `Bearer ${login.body.token}` }
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true, mediaCleanupWarning: true });
});

test('media upload rejects malformed base64 and oversized parsed bodies', async () => {
  const requests = mockSupabase();
  const login = await invoke('POST', '/api/admin/login', { body: { password: 'test-admin-password' } });
  const headers = { authorization: `Bearer ${login.body.token}` };
  const malformed = await invoke('POST', '/api/admin/banners', {
    headers,
    body: { media: 'data:image/png;base64,not-base64!' }
  });
  assert.equal(malformed.status, 400);
  assert.equal(requests.length, 0);

  const oversized = await invoke('POST', '/api/admin/banners', {
    headers,
    body: { media: `data:image/png;base64,${'A'.repeat(4.5 * 1024 * 1024)}` }
  });
  assert.equal(oversized.status, 413);
  assert.equal(requests.length, 0);
});

test('unknown API paths return a JSON 404', async () => {
  const result = await invoke('GET', '/api/not-a-real-route');
  assert.equal(result.status, 404);
  assert.deepEqual(result.body, { error: 'API route not found.' });
});

test('unconfigured backend fails closed', async () => {
  delete process.env.SESSION_SECRET;
  const result = await invoke('GET', '/api/store');
  assert.equal(result.status, 503);
  assert.match(result.body.error, /not configured/i);
});
