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
function requireObjectBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw Object.assign(new Error('The request body must be a JSON object.'), { status: 400 });
  }
  return body;
}
async function readBody(req) {
  const maxBytes = 4.4 * 1024 * 1024;
  if (req.body !== undefined) {
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body || '{}'); }
      catch { throw Object.assign(new Error('Invalid JSON request.'), { status: 400 }); }
    }
    body = requireObjectBody(body);
    if (Buffer.byteLength(JSON.stringify(body)) > maxBytes) {
      throw Object.assign(new Error('Request is too large. Media files must be 3 MB or smaller.'), { status: 413 });
    }
    return body;
  }
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('Request is too large. Media files must be 3 MB or smaller.'), { status: 413 });
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('Invalid JSON request.'), { status: 400 }); }
  return requireObjectBody(body);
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
    const message = typeof data?.message === 'string' ? data.message : 'Supabase request failed.';
    const error = new Error(message);
    const recordMissing = /product not found|record not found/i.test(message);
    error.status = recordMissing ? 404 : (response.status === 404 ? 503 : 502);
    error.publicMessage = recordMissing ? 'The selected product or record was not found.' : 'Could not connect to Supabase.';
    if (response.status === 404 && path.includes('myshop_store')) {
      error.status = 503;
      error.publicMessage = 'The Supabase store schema is not ready.';
    }
    throw error;
  }
  return data;
}
async function getStore() {
  const rows = await sb('/rest/v1/myshop_store?key=eq.main&select=data');
  if (!Array.isArray(rows) || rows.length === 0) throw Object.assign(new Error('The Supabase store record is missing.'), { status: 503 });
  return rows[0].data;
}
function publicItems(items) {
  if (!Array.isArray(items)) return [];
  return items.filter(item => item && typeof item === 'object' && !Array.isArray(item)).map(({ mediaKey, ...item }) => item);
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
  if (!match) throw Object.assign(new Error('Choose a supported photo or video.'), { status: 400 });
  const mime = match[1]; const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.toString('base64') !== match[2]) throw Object.assign(new Error('The media file is not valid base64 data.'), { status: 400 });
  if (bytes.length > MAX_MEDIA_BYTES) throw Object.assign(new Error('Files must be 3 MB or smaller.'), { status: 413 });
  const key = `${crypto.randomUUID()}${MIME_EXTENSIONS[mime]}`;
  const root = process.env.SUPABASE_URL.replace(/\/$/, '');
  const response = await fetch(`${root}/storage/v1/object/myshop-media/${key}`, {
    method: 'POST', headers: sbHeaders({ 'Content-Type': mime, 'x-upsert': 'false' }), body: bytes
  });
  if (!response.ok) {
    const detail = await response.text();
    throw Object.assign(new Error(detail || 'Media upload failed.'), { status: 502, publicMessage: 'The media upload failed.' });
  }
  return { key, url: `${root}/storage/v1/object/public/myshop-media/${key}`, type: mime.startsWith('video/') ? 'video' : 'image' };
}
async function deleteMedia(key) {
  if (!key || !/^[\w.-]+$/.test(key)) return;
  const root = process.env.SUPABASE_URL.replace(/\/$/, '');
  const response = await fetch(`${root}/storage/v1/object/myshop-media`, {
    method: 'DELETE', headers: sbHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ prefixes: [key] })
  });
  if (!response.ok) throw new Error('The media file could not be removed from storage.');
}

module.exports = async function supabaseApi(req, res) {
  const path = new URL(req.url, 'https://my-shop.invalid').pathname;
  if (req.method === 'GET' && path === '/api/health') {
    if (!configured()) return json(res, 503, { ok: false, error: 'Supabase and Vercel environment variables are not configured.' });
    try {
      await getStore();
      await sb('/storage/v1/bucket/myshop-media');
      return json(res, 200, { ok: true, database: 'supabase-postgres', media: 'supabase-storage' });
    } catch (error) {
      return json(res, 503, { ok: false, database: 'supabase-postgres', media: 'unavailable', error: 'The Supabase database or media bucket is not ready.' });
    }
  }
  if (!configured()) return json(res, 503, { error: 'The Supabase database, storage, and admin secrets are not configured.' });

  try {
    if (req.method === 'GET' && path === '/api/store') {
      const store = await getStore();
      return json(res, 200, { products: publicItems(store?.products), banners: publicItems(store?.banners) });
    }
    if (req.method === 'POST' && path === '/api/admin/login') {
      const body = await readBody(req);
      if (typeof body.password !== 'string' || !safeEqual(body.password, process.env.ADMIN_PASSWORD)) return json(res, 401, { error: 'Incorrect password.' });
      return json(res, 200, { token: sign({ exp: Date.now() + 8 * 60 * 60 * 1000 }) });
    }
    if (req.method === 'GET' && path === '/api/admin/messages') {
      if (!isAdmin(req)) return json(res, 401, { error: 'Admin sign-in required.' });
      const store = await getStore();
      return json(res, 200, { messages: store.messages || [] });
    }
    if (req.method === 'POST' && path === '/api/orders') {
      const body = await readBody(req);
      const name = String(body.name || '').trim(); const phone = String(body.phone || '').trim();
      const productId = String(body.productId || ''); const msg = String(body.message || '').trim();
      if (!name || name.length > 120 || !phone || phone.length > 40 || msg.length > 2000 || !productId) return json(res, 400, { error: 'Enter your name, phone number, and choose a product.' });
      await mutate('create_order', { id: crypto.randomUUID(), productId, name, phone, msg, time: new Date().toISOString() });
      return json(res, 201, { ok: true });
    }
    if (path.startsWith('/api/admin/')) {
      if (!isAdmin(req)) return json(res, 401, { error: 'Admin sign-in required.' });
      if (req.method === 'POST' && ['/api/admin/products', '/api/admin/banners'].includes(path)) {
        const body = await readBody(req); const isProduct = path.endsWith('/products');
        const name = String(body.name || '').trim(); const price = String(body.price ?? '').trim(); const category = String(body.category || 'other');
        if (isProduct && (!name || name.length > 160 || !/^\d+(?:\.\d{1,2})?$/.test(price) || Number(price) < 0 || !['stationery', 'sports', 'office', 'other'].includes(category))) return json(res, 400, { error: 'Enter a product name, collection, and valid price.' });
        const media = await saveMedia(body.media);
        const item = isProduct
          ? { id: crypto.randomUUID(), name, price, category, type: media.type, img: media.url, mediaKey: media.key }
          : { id: crypto.randomUUID(), type: media.type, url: media.url, mediaKey: media.key };
        try { await mutate(isProduct ? 'add_product' : 'add_banner', item); }
        catch (error) {
          try { await deleteMedia(media.key); }
          catch (cleanupError) { console.error('MY SHOP media cleanup:', cleanupError.message); }
          throw error;
        }
        return json(res, 201, { item });
      }
      const match = path.match(/^\/api\/admin\/(products|banners|messages)\/([\w-]+)$/);
      if (req.method === 'DELETE' && match) {
        const result = await mutate(`delete_${match[1].slice(0, -1)}`, { id: decodeURIComponent(match[2]) });
        let mediaCleanupWarning = false;
        if (result?.removed?.mediaKey) {
          try { await deleteMedia(result.removed.mediaKey); }
          catch (cleanupError) {
            mediaCleanupWarning = true;
            console.error('MY SHOP media cleanup:', cleanupError.message);
          }
        }
        return json(res, 200, { ok: true, mediaCleanupWarning });
      }
    }
    return json(res, 404, { error: 'API route not found.' });
  } catch (error) {
    console.error('MY SHOP API:', error.message);
    const status = error.status || 500;
    const publicMessage = error.publicMessage || (error.status ? error.message : 'Something went wrong while contacting Supabase.');
    return json(res, status, { error: publicMessage });
  }
};
