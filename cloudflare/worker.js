const MEDIA_TYPES = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif',
  'image/webp': '.webp', 'image/avif': '.avif', 'video/mp4': '.mp4',
  'video/webm': '.webm', 'video/ogg': '.ogv', 'video/quicktime': '.mov'
};
const MAX_MEDIA_BYTES = 3 * 1024 * 1024;
const encoder = new TextEncoder();

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      ...headers
    }
  });
}
function base64url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function fromBase64url(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  return Uint8Array.from(atob(base64), char => char.charCodeAt(0));
}
async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function createToken(secret) {
  const payload = base64url(encoder.encode(JSON.stringify({ exp: Date.now() + 8 * 60 * 60 * 1000 })));
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(payload));
  return `${payload}.${base64url(new Uint8Array(signature))}`;
}
async function isAdmin(request, secret) {
  if (!secret) return false;
  const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) return false;
  try {
    const valid = await crypto.subtle.verify('HMAC', await hmacKey(secret), fromBase64url(signature), encoder.encode(payload));
    if (!valid) return false;
    return JSON.parse(new TextDecoder().decode(fromBase64url(payload))).exp > Date.now();
  } catch { return false; }
}
async function passwordMatches(submitted, expected) {
  if (typeof submitted !== 'string' || typeof expected !== 'string' || submitted.length !== expected.length) return false;
  const [a, b] = await Promise.all([submitted, expected].map(value => crypto.subtle.digest('SHA-256', encoder.encode(value))));
  const left = new Uint8Array(a); const right = new Uint8Array(b);
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left[index] ^ right[index];
  return difference === 0;
}
async function readJson(request) {
  const length = Number(request.headers.get('Content-Length') || 0);
  if (length > 4.4 * 1024 * 1024) throw Object.assign(new Error('অনুরোধটি খুব বড়; মিডিয়া সর্বোচ্চ ৩ MB হতে পারে।'), { status: 413 });
  try { return await request.json(); }
  catch { throw Object.assign(new Error('ভুল JSON অনুরোধ।'), { status: 400 }); }
}
async function records(db, kind) {
  const result = await db.prepare('SELECT payload FROM store_records WHERE kind = ? ORDER BY created_at DESC').bind(kind).all();
  return (result.results || []).map(row => JSON.parse(row.payload));
}
async function insert(db, kind, item) {
  await db.prepare('INSERT INTO store_records (id, kind, created_at, payload) VALUES (?, ?, ?, ?)')
    .bind(item.id, kind, item.time || new Date().toISOString(), JSON.stringify(item)).run();
}
async function requireAdmin(request, env) {
  return isAdmin(request, env.SESSION_SECRET);
}
async function saveMedia(env, request, dataUrl) {
  const match = /^data:(image\/(?:jpeg|png|gif|webp|avif)|video\/(?:mp4|webm|ogg|quicktime));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!match) throw Object.assign(new Error('সমর্থিত ছবি বা ভিডিও নির্বাচন করুন।'), { status: 400 });
  const mime = match[1];
  const bytes = Uint8Array.from(atob(match[2]), char => char.charCodeAt(0));
  if (!bytes.length || bytes.byteLength > MAX_MEDIA_BYTES) throw Object.assign(new Error('ফাইলের সর্বোচ্চ সাইজ ৩ MB।'), { status: 413 });
  const key = `${crypto.randomUUID()}${MEDIA_TYPES[mime]}`;
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: mime, cacheControl: 'public, max-age=31536000, immutable' } });
  return { key, url: new URL(`/uploads/${key}`, request.url).toString(), type: mime.startsWith('video/') ? 'video' : 'image' };
}
async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: json({}, 200).headers });
  if (method === 'GET' && path === '/api/health') {
    await env.DB.prepare('SELECT 1').first();
    return json({ ok: true, database: 'cloudflare-d1', media: 'r2' });
  }
  if (method === 'GET' && path === '/api/store') {
    const [products, banners] = await Promise.all([records(env.DB, 'product'), records(env.DB, 'banner')]);
    return json({ products, banners });
  }
  if (method === 'POST' && path === '/api/admin/login') {
    if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) return json({ error: 'Cloudflare Worker Secrets-এ ADMIN_PASSWORD ও SESSION_SECRET যোগ করুন।' }, 503);
    const body = await readJson(request);
    if (!await passwordMatches(body.password, env.ADMIN_PASSWORD)) return json({ error: 'ভুল পাসওয়ার্ড!' }, 401);
    return json({ token: await createToken(env.SESSION_SECRET) });
  }
  if (method === 'GET' && path === '/api/admin/messages') {
    if (!await requireAdmin(request, env)) return json({ error: 'অ্যাডমিন হিসেবে প্রবেশ করুন।' }, 401);
    return json({ messages: await records(env.DB, 'message') });
  }
  if (method === 'POST' && path === '/api/orders') {
    const body = await readJson(request);
    const name = String(body.name || '').trim();
    const phone = String(body.phone || '').trim();
    const productId = String(body.productId || '');
    const msg = String(body.message || '').trim();
    if (!name || name.length > 120 || !phone || phone.length > 40 || msg.length > 2000 || !productId) return json({ error: 'নাম, ফোন নম্বর এবং পণ্য নির্বাচন করুন।' }, 400);
    const productRow = await env.DB.prepare("SELECT payload FROM store_records WHERE id = ? AND kind = 'product'").bind(productId).first();
    if (!productRow) return json({ error: 'পণ্যটি আর পাওয়া যাচ্ছে না।' }, 404);
    const product = JSON.parse(productRow.payload);
    await insert(env.DB, 'message', { id: crypto.randomUUID(), productId, product: product.name, name, phone, msg, time: new Date().toISOString() });
    return json({ ok: true }, 201);
  }
  if (path.startsWith('/api/admin/')) {
    if (!await requireAdmin(request, env)) return json({ error: 'অ্যাডমিন হিসেবে প্রবেশ করুন।' }, 401);
    if (method === 'POST' && ['/api/admin/products', '/api/admin/banners'].includes(path)) {
      const body = await readJson(request);
      const isProduct = path.endsWith('/products');
      const name = String(body.name || '').trim();
      const price = String(body.price ?? '').trim();
      const category = String(body.category || 'other');
      if (isProduct && (!name || name.length > 160 || !/^\d+(?:\.\d{1,2})?$/.test(price) || Number(price) < 0 || !['stationery', 'sports', 'office', 'other'].includes(category))) {
        return json({ error: 'পণ্যের নাম, ক্যাটাগরি ও সঠিক দাম দিন।' }, 400);
      }
      const media = await saveMedia(env, request, body.media);
      const item = isProduct
        ? { id: crypto.randomUUID(), name, price, category, type: media.type, img: media.url, mediaKey: media.key }
        : { id: crypto.randomUUID(), type: media.type, url: media.url, mediaKey: media.key };
      try { await insert(env.DB, isProduct ? 'product' : 'banner', item); }
      catch (error) { await env.MEDIA.delete(media.key); throw error; }
      return json({ item }, 201);
    }
    const match = path.match(/^\/api\/admin\/(products|banners|messages)\/([\w-]+)$/);
    if (method === 'DELETE' && match) {
      const kind = match[1].slice(0, -1);
      const id = decodeURIComponent(match[2]);
      const row = await env.DB.prepare('SELECT kind, payload FROM store_records WHERE id = ?').bind(id).first();
      if (!row || row.kind !== kind) return json({ error: 'রেকর্ড পাওয়া যায়নি।' }, 404);
      await env.DB.prepare('DELETE FROM store_records WHERE id = ?').bind(id).run();
      const item = JSON.parse(row.payload);
      if (item.mediaKey) await env.MEDIA.delete(item.mediaKey);
      return json({ ok: true });
    }
    return json({ error: 'API route পাওয়া যায়নি।' }, 404);
  }
  if (method === 'GET' && path.startsWith('/uploads/')) {
    const key = path.slice('/uploads/'.length);
    if (!/^[\w-]+\.(?:jpg|png|gif|webp|avif|mp4|webm|ogv|mov)$/.test(key)) return json({ error: 'মিডিয়া ফাইল পাওয়া যায়নি।' }, 404);
    const object = await env.MEDIA.get(key);
    if (!object) return json({ error: 'মিডিয়া ফাইল পাওয়া যায়নি।' }, 404);
    const headers = new Headers({
      'Content-Type': object.httpMetadata?.contentType || 'application/octet-stream',
      'Cache-Control': object.httpMetadata?.cacheControl || 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*'
    });
    return new Response(object.body, { headers });
  }
  return json({ error: 'API endpoint পাওয়া যায়নি।' }, 404);
}

export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch (error) {
      console.error('MY SHOP Worker error:', error.message);
      return json({ error: error.status ? error.message : 'সার্ভারে সমস্যা হয়েছে। Worker binding ও D1 migration যাচাই করুন।' }, error.status || 500);
    }
  }
};
