'use strict';

const crypto = require('node:crypto');

const MAX_MEDIA_BYTES = 3 * 1024 * 1024;
const MIME_EXTENSIONS = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif',
  'image/webp': '.webp', 'image/avif': '.avif', 'video/mp4': '.mp4',
  'video/webm': '.webm', 'video/ogg': '.ogv', 'video/quicktime': '.mov'
};

function reply(res, status, body) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.statusCode = status;
  res.end(JSON.stringify(body));
}
function databaseConfigurationError() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return 'Vercel API চলছে, কিন্তু Supabase সংযুক্ত হয়নি। Vercel Environment Variables-এ SUPABASE_URL এবং SUPABASE_SERVICE_ROLE_KEY সেট করুন; README-তে ধাপ আছে।';
  }
  return null;
}
function adminConfigurationError() {
  if (!process.env.ADMIN_PASSWORD || !process.env.SESSION_SECRET) {
    return 'অ্যাডমিন লগইন চালু করতে Vercel-এ ADMIN_PASSWORD ও SESSION_SECRET সেট করুন।';
  }
  return null;
}
function supabaseHeaders(extra = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return { apikey: key, Authorization: `Bearer ${key}`, ...extra };
}
async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 4.4 * 1024 * 1024) throw Object.assign(new Error('আপলোডটি Vercel API সীমার চেয়ে বড়। ৩ MB বা তার কম ফাইল দিন।'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('অনুরোধটি JSON ফরম্যাটে নয়।'), { status: 400 }); }
}
async function supabase(path, options = {}) {
  const root = process.env.SUPABASE_URL.replace(/\/$/, '');
  const response = await fetch(`${root}${path}`, {
    ...options,
    headers: supabaseHeaders({ 'Content-Type': 'application/json', ...(options.headers || {}) })
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    const message = typeof data?.message === 'string' ? data.message : 'ডাটাবেজে যোগাযোগ করা যায়নি।';
    const err = new Error(message);
    if (response.status === 404 && path.includes('myshop_store')) {
      err.status = 503;
      err.message = 'Supabase store table নেই। README-এর supabase/schema.sql চালান।';
    } else if (/product not found|record not found/i.test(message)) {
      err.status = 404;
    } else {
      err.status = response.status === 404 ? 503 : 502;
    }
    throw err;
  }
  return data;
}
async function getStore() {
  const rows = await supabase('/rest/v1/myshop_store?key=eq.main&select=data');
  if (!Array.isArray(rows) || !rows.length) {
    throw Object.assign(new Error('Supabase-এ store schema তৈরি করা হয়নি। README-এর supabase/schema.sql চালান।'), { status: 503 });
  }
  return rows[0].data;
}
async function mutateStore(operation, payload) {
  const result = await supabase('/rest/v1/rpc/myshop_mutate', {
    method: 'POST', body: JSON.stringify({ operation, payload })
  });
  return result;
}
function safeEqual(left, right) {
  const a = crypto.createHash('sha256').update(String(left)).digest();
  const b = crypto.createHash('sha256').update(String(right)).digest();
  return crypto.timingSafeEqual(a, b) && String(left).length === String(right).length;
}
function createToken() {
  const secret = process.env.SESSION_SECRET;
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + 8 * 60 * 60 * 1000 })).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
function isAdmin(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) return false;
  const expected = crypto.createHmac('sha256', process.env.SESSION_SECRET).update(payload).digest();
  let actual;
  try { actual = Buffer.from(signature, 'base64url'); } catch { return false; }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return false;
  try { return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).exp > Date.now(); }
  catch { return false; }
}
function requireAdmin(req, res) {
  if (isAdmin(req)) return true;
  reply(res, 401, { error: 'অ্যাডমিন হিসেবে প্রবেশ করুন।' });
  return false;
}
async function uploadMedia(dataUrl) {
  const match = /^data:(image\/(?:jpeg|png|gif|webp|avif)|video\/(?:mp4|webm|ogg|quicktime));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!match) throw Object.assign(new Error('সমর্থিত ছবি বা ভিডিও নির্বাচন করুন।'), { status: 400 });
  const mime = match[1];
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > MAX_MEDIA_BYTES) {
    throw Object.assign(new Error('Vercel-এ আপলোডের জন্য ফাইল সর্বোচ্চ ৩ MB হতে হবে।'), { status: 413 });
  }
  const key = `${crypto.randomUUID()}${MIME_EXTENSIONS[mime]}`;
  const root = process.env.SUPABASE_URL.replace(/\/$/, '');
  const response = await fetch(`${root}/storage/v1/object/myshop-media/${key}`, {
    method: 'POST',
    headers: supabaseHeaders({ 'Content-Type': mime, 'x-upsert': 'false' }),
    body: bytes
  });
  if (!response.ok) {
    const text = await response.text();
    throw Object.assign(new Error(text || 'Supabase Storage-এ মিডিয়া আপলোড করা যায়নি।'), { status: 502 });
  }
  return {
    key,
    url: `${root}/storage/v1/object/public/myshop-media/${key}`,
    type: mime.startsWith('video/') ? 'video' : 'image'
  };
}
async function deleteMedia(key) {
  if (!key || !/^[\w.-]+$/.test(key)) return;
  const root = process.env.SUPABASE_URL.replace(/\/$/, '');
  await fetch(`${root}/storage/v1/object/myshop-media`, {
    method: 'DELETE',
    headers: supabaseHeaders(),
    body: JSON.stringify({ prefixes: [key] })
  });
}

module.exports = async function vercelApi(req, res) {
  const databaseError = databaseConfigurationError();
  const adminError = adminConfigurationError();
  const pathname = new URL(req.url, 'https://my-shop.invalid').pathname;
  if (req.method === 'GET' && pathname === '/api/health') {
    const error = databaseError || adminError;
    return reply(res, error ? 503 : 200, { ok: !error, message: error || 'Vercel API is running.' });
  }
  if (databaseError) return reply(res, 503, { error: databaseError });
  if ((pathname === '/api/admin/login' || pathname.startsWith('/api/admin/')) && adminError) {
    return reply(res, 503, { error: adminError });
  }

  try {
    if (req.method === 'GET' && pathname === '/api/store') {
      const store = await getStore();
      return reply(res, 200, { products: store.products || [], banners: store.banners || [] });
    }
    if (req.method === 'POST' && pathname === '/api/admin/login') {
      const body = await readBody(req);
      if (typeof body.password !== 'string' || !safeEqual(body.password, process.env.ADMIN_PASSWORD)) {
        return reply(res, 401, { error: 'ভুল পাসওয়ার্ড!' });
      }
      return reply(res, 200, { token: createToken() });
    }
    if (req.method === 'GET' && pathname === '/api/admin/messages') {
      if (!requireAdmin(req, res)) return;
      const store = await getStore();
      return reply(res, 200, { messages: store.messages || [] });
    }
    if (req.method === 'POST' && pathname === '/api/orders') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const phone = String(body.phone || '').trim();
      const message = String(body.message || '').trim();
      const productId = String(body.productId || '');
      if (!name || name.length > 120 || !phone || phone.length > 40 || message.length > 2000 || !productId) {
        return reply(res, 400, { error: 'নাম, সঠিক ফোন নম্বর এবং পণ্য নির্বাচন করুন।' });
      }
      await mutateStore('create_order', {
        id: crypto.randomUUID(), productId, name, phone, msg: message, time: new Date().toISOString()
      });
      return reply(res, 201, { ok: true });
    }
    if (pathname.startsWith('/api/admin/')) {
      if (!requireAdmin(req, res)) return;
      if (req.method === 'POST' && ['/api/admin/products', '/api/admin/banners'].includes(pathname)) {
        const body = await readBody(req);
        const product = pathname.endsWith('/products');
        const name = String(body.name || '').trim();
        const price = String(body.price ?? '').trim();
        const category = String(body.category || 'other');
        if (product && (!name || name.length > 160 || !/^\d+(?:\.\d{1,2})?$/.test(price) || Number(price) < 0 || !['stationery', 'sports', 'office', 'other'].includes(category))) {
          return reply(res, 400, { error: 'পণ্যের নাম, ক্যাটাগরি ও সঠিক দাম দিন।' });
        }
        const media = await uploadMedia(body.media);
        const item = product
          ? { id: crypto.randomUUID(), name, price, category, type: media.type, img: media.url, mediaKey: media.key }
          : { id: crypto.randomUUID(), type: media.type, url: media.url, mediaKey: media.key };
        try {
          await mutateStore(product ? 'add_product' : 'add_banner', item);
        } catch (error) {
          await deleteMedia(media.key);
          throw error;
        }
        return reply(res, 201, { item });
      }
      const match = pathname.match(/^\/api\/admin\/(products|banners|messages)\/([\w-]+)$/);
      if (req.method === 'DELETE' && match) {
        const [, type, id] = match;
        const result = await mutateStore(`delete_${type.slice(0, -1)}`, { id });
        if (result?.removed?.mediaKey) await deleteMedia(result.removed.mediaKey);
        return reply(res, 200, { ok: true });
      }
    }
    return reply(res, 404, { error: 'API endpoint পাওয়া যায়নি।' });
  } catch (error) {
    console.error('MY SHOP API error:', error.message);
    return reply(res, error.status || 500, { error: error.status ? error.message : 'সার্ভারে সমস্যা হয়েছে। Supabase configuration যাচাই করুন।' });
  }
};
