'use strict';

const crypto = require('node:crypto');

const MAX_MEDIA_BYTES = 3 * 1024 * 1024;
const MIME_EXTENSIONS = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp',
  'image/avif': '.avif', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/ogg': '.ogv', 'video/quicktime': '.mov'
};
function json(res, status, body) {
  const content = Buffer.from(JSON.stringify(body));
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Length', content.length);
  res.end(content);
}
function configured() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.ADMIN_PASSWORD && process.env.SESSION_SECRET);
}
async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4.4 * 1024 * 1024) throw Object.assign(new Error('অনুরোধটি খুব বড়; মিডিয়া সর্বোচ্চ ৩ MB হতে পারে।'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('ভুল JSON অনুরোধ।'), { status: 400 }); }
}
function sbHeaders(extra = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return { apikey: key, Authorization: `Bearer ${key}`, ...extra };
}
async function sb(path, options = {}) {
  const root = process.env.SUPABASE_URL.replace(/\/$/, '');
  const response = await fetch(`${root}${path}`, {
    ...options,
    headers: sbHeaders({ 'Content-Type': 'application/json', ...(options.headers || {}) })
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    const message = typeof data?.message === 'string' ? data.message : 'Supabase-এ যোগাযোগ করা যায়নি।';
    const error = new Error(message);
    error.status = /product not found|record not found/i.test(message) ? 404 : (response.status === 404 ? 503 : 502);
    if (response.status === 404 && path.includes('myshop_store')) error.message = 'Supabase schema এখনও তৈরি হয়নি। README-তে setup দেখুন।';
    throw error;
  }
  return data;
}
async function getStore() {
  const rows = await sb('/rest/v1/myshop_store?key=eq.main&select=data');
  if (!Array.isArray(rows) || rows.length === 0) throw Object.assign(new Error('Supabase-এ store record পাওয়া যায়নি।'), { status: 503 });
  return rows[0].data;
}
async function mutate(op, payload) {
  return sb('/rest/v1/rpc/myshop_mutate', { method: 'POST', body: JSON.stringify({ op, payload }) });
}
function sign(data) {
  const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
  const sig = crypto.createHmac('sha256', process.env.SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
function isAdmin(req) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) return false;
  const expected = crypto.createHmac('sha256', process.env.SESSION_SECRET).update(payload).digest();
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return false;
  try { return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).exp > Date.now(); }
  catch { return false; }
}
function safeEqual(a, b) {
  const left = crypto.createHash('sha256').update(String(a)).digest();
  const right = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(left, right) && String(a).length === String(b).length;
}
async function saveMedia(dataUrl) {
  const match = /^data:(image\/(?:jpeg|png|gif|webp|avif)|video\/(?:mp4|webm|ogg|quicktime));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!match) throw Object.assign(new Error('সমর্থিত ছবি বা ভিডিও নির্বাচন করুন।'), { status: 400 });
  const mime = match[1]; const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > MAX_MEDIA_BYTES) throw Object.assign(new Error('ফাইলের সর্বোচ্চ সাইজ ৩ MB।'), { status: 413 });
  const key = `${crypto.randomUUID()}${MIME_EXTENSIONS[mime]}`;
  const root = process.env.SUPABASE_URL.replace(/\/$/, '');
  const response = await fetch(`${root}/storage/v1/object/myshop-media/${key}`, {
    method: 'POST', headers: sbHeaders({ 'Content-Type': mime, 'x-upsert': 'false' }), body: bytes
  });
  if (!response.ok) {
    const detail = await response.text();
    throw Object.assign(new Error(detail || 'Supabase Storage-এ media upload হয়নি।'), { status: 502 });
  }
  return { key, url: `${root}/storage/v1/object/public/myshop-media/${key}`, type: mime.startsWith('video/') ? 'video' : 'image' };
}
async function deleteMedia(key) {
  if (!key || !/^[\w.-]+$/.test(key)) return;
  const root = process.env.SUPABASE_URL.replace(/\/$/, '');
  await fetch(`${root}/storage/v1/object/myshop-media`, {
    method: 'DELETE', headers: sbHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ prefixes: [key] })
  });
}

module.exports = async function supabaseApi(req, res) {
  const path = new URL(req.url, 'https://my-shop.invalid').pathname;
  if (req.method === 'GET' && path === '/api/health') {
    if (!configured()) return json(res, 503, { ok: false, error: 'Supabase/Vercel environment variables সেট হয়নি।' });
    try {
      await getStore();
      await sb('/storage/v1/bucket/myshop-media');
      return json(res, 200, { ok: true, database: 'supabase-postgres', media: 'supabase-storage' });
    } catch (error) {
      return json(res, 503, { ok: false, database: 'supabase-postgres', media: 'unavailable', error: 'Supabase database or media bucket is not ready.' });
    }
  }
  if (!configured()) return json(res, 503, { error: 'Supabase database, storage ও admin secrets configure করা হয়নি।' });

  try {
    if (req.method === 'GET' && path === '/api/store') {
      const store = await getStore();
      return json(res, 200, { products: store.products || [], banners: store.banners || [] });
    }
    if (req.method === 'POST' && path === '/api/admin/login') {
      const body = await readBody(req);
      if (typeof body.password !== 'string' || !safeEqual(body.password, process.env.ADMIN_PASSWORD)) return json(res, 401, { error: 'ভুল পাসওয়ার্ড!' });
      return json(res, 200, { token: sign({ exp: Date.now() + 8 * 60 * 60 * 1000 }) });
    }
    if (req.method === 'GET' && path === '/api/admin/messages') {
      if (!isAdmin(req)) return json(res, 401, { error: 'অ্যাডমিন হিসেবে প্রবেশ করুন।' });
      const store = await getStore();
      return json(res, 200, { messages: store.messages || [] });
    }
    if (req.method === 'POST' && path === '/api/orders') {
      const body = await readBody(req);
      const name = String(body.name || '').trim(); const phone = String(body.phone || '').trim();
      const productId = String(body.productId || ''); const msg = String(body.message || '').trim();
      if (!name || name.length > 120 || !phone || phone.length > 40 || msg.length > 2000 || !productId) return json(res, 400, { error: 'নাম, ফোন নম্বর এবং পণ্য নির্বাচন করুন।' });
      await mutate('create_order', { id: crypto.randomUUID(), productId, name, phone, msg, time: new Date().toISOString() });
      return json(res, 201, { ok: true });
    }
    if (path.startsWith('/api/admin/')) {
      if (!isAdmin(req)) return json(res, 401, { error: 'অ্যাডমিন হিসেবে প্রবেশ করুন।' });
      if (req.method === 'POST' && ['/api/admin/products', '/api/admin/banners'].includes(path)) {
        const body = await readBody(req); const isProduct = path.endsWith('/products');
        const name = String(body.name || '').trim(); const price = String(body.price ?? '').trim(); const category = String(body.category || 'other');
        if (isProduct && (!name || name.length > 160 || !/^\d+(?:\.\d{1,2})?$/.test(price) || Number(price) < 0 || !['stationery', 'sports', 'office', 'other'].includes(category))) return json(res, 400, { error: 'পণ্যের নাম, ক্যাটাগরি ও সঠিক দাম দিন।' });
        const media = await saveMedia(body.media);
        const item = isProduct
          ? { id: crypto.randomUUID(), name, price, category, type: media.type, img: media.url, mediaKey: media.key }
          : { id: crypto.randomUUID(), type: media.type, url: media.url, mediaKey: media.key };
        try { await mutate(isProduct ? 'add_product' : 'add_banner', item); }
        catch (error) { await deleteMedia(media.key); throw error; }
        return json(res, 201, { item });
      }
      const match = path.match(/^\/api\/admin\/(products|banners|messages)\/([\w-]+)$/);
      if (req.method === 'DELETE' && match) {
        const result = await mutate(`delete_${match[1].slice(0, -1)}`, { id: decodeURIComponent(match[2]) });
        if (result?.removed?.mediaKey) await deleteMedia(result.removed.mediaKey);
        return json(res, 200, { ok: true });
      }
    }
    return json(res, 404, { error: 'API route পাওয়া যায়নি।' });
  } catch (error) {
    console.error('MY SHOP API:', error.message);
    return json(res, error.status || 500, { error: error.status ? error.message : 'Supabase API-তে সমস্যা হয়েছে।' });
  }
};
