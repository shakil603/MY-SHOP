'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(ROOT, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'my-shop.sqlite');
const PORT = Number(process.env.PORT || 3000);
const MAX_BODY = 4.4 * 1024 * 1024;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET;
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
const MIME_EXTENSIONS = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif',
  'image/webp': '.webp', 'image/avif': '.avif', 'video/mp4': '.mp4',
  'video/webm': '.webm', 'video/ogg': '.ogv', 'video/quicktime': '.mov'
};
const MIME_TYPES = Object.fromEntries(Object.entries(MIME_EXTENSIONS).map(([type, ext]) => [ext, type]));

fsSync.mkdirSync(DATA_DIR, { recursive: true });
fsSync.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(DB_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS store_records (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('product', 'banner', 'message')),
    created_at TEXT NOT NULL,
    payload TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS store_records_kind_created
    ON store_records(kind, created_at DESC);
`);

const selectByKind = db.prepare('SELECT payload FROM store_records WHERE kind = ? ORDER BY created_at DESC');
const selectById = db.prepare('SELECT kind, payload FROM store_records WHERE id = ?');
const insertRecord = db.prepare('INSERT INTO store_records (id, kind, created_at, payload) VALUES (?, ?, ?, ?)');
const deleteRecord = db.prepare('DELETE FROM store_records WHERE id = ?');
const selectProduct = db.prepare("SELECT payload FROM store_records WHERE id = ? AND kind = 'product'");
function transaction(callback) {
  return (...args) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback(...args);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
}
const addRecord = transaction((kind, record) => {
  insertRecord.run(String(record.id), kind, record.time || new Date().toISOString(), JSON.stringify(record));
});
const createOrder = transaction(order => {
  const row = selectProduct.get(order.productId);
  if (!row) throw Object.assign(new Error('পণ্যটি আর পাওয়া যাচ্ছে না।'), { status: 404 });
  const product = JSON.parse(row.payload);
  const message = {
    id: order.id, productId: order.productId, product: product.name,
    name: order.name, phone: order.phone, msg: order.msg,
    time: order.time
  };
  insertRecord.run(message.id, 'message', message.time, JSON.stringify(message));
});
const removeRecord = transaction((id, expectedKind) => {
  const row = selectById.get(id);
  if (!row || row.kind !== expectedKind) return null;
  const record = JSON.parse(row.payload);
  deleteRecord.run(id);
  return { kind: row.kind, record };
});

function list(kind) {
  return selectByKind.all(kind).map(row => JSON.parse(row.payload));
}
function json(res, status, payload, headers = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers
  });
  res.end(body);
}
async function readJson(req) {
  const parts = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY) throw Object.assign(new Error('অনুরোধটি খুব বড়। মিডিয়া ফাইল ৩ MB বা কম রাখুন।'), { status: 413 });
    parts.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('ভুল JSON অনুরোধ।'), { status: 400 }); }
}
function safeEqual(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a)).digest();
  const hashB = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(hashA, hashB) && String(a).length === String(b).length;
}
function createToken() {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + 8 * 60 * 60 * 1000 })).toString('base64url');
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
function isAdmin(req) {
  if (!SESSION_SECRET) return false;
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) return false;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest();
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return false;
  try { return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).exp > Date.now(); }
  catch { return false; }
}
function adminRequired(req, res) {
  if (isAdmin(req)) return true;
  json(res, 401, { error: 'অ্যাডমিন হিসেবে প্রবেশ করুন।' });
  return false;
}
function publicMediaUrl(filename, req) {
  if (PUBLIC_BASE_URL) return `${PUBLIC_BASE_URL}/uploads/${filename}`;
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto = forwardedProto ? String(forwardedProto).split(',')[0] : 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}/uploads/${filename}`;
}
async function saveMedia(dataUrl, req) {
  const match = /^data:(image\/(?:jpeg|png|gif|webp|avif)|video\/(?:mp4|webm|ogg|quicktime));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!match) throw Object.assign(new Error('সমর্থিত ছবি বা ভিডিও নির্বাচন করুন।'), { status: 400 });
  const mime = match[1];
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > 3 * 1024 * 1024) throw Object.assign(new Error('ফাইলের সর্বোচ্চ সাইজ ৩ MB।'), { status: 413 });
  const filename = `${crypto.randomUUID()}${MIME_EXTENSIONS[mime]}`;
  await fs.writeFile(path.join(UPLOAD_DIR, filename), bytes, { flag: 'wx' });
  return { url: publicMediaUrl(filename, req), filename, type: mime.startsWith('video/') ? 'video' : 'image' };
}
async function deleteMedia(filename) {
  if (typeof filename === 'string' && /^[\w-]+\.(?:jpg|png|gif|webp|avif|mp4|webm|ogv|mov)$/.test(filename)) {
    await fs.rm(path.join(UPLOAD_DIR, filename), { force: true });
  }
}
async function serveMedia(req, res, pathname) {
  const filename = path.basename(pathname);
  if (filename !== pathname.slice('/uploads/'.length)) return json(res, 404, { error: 'Not found.' });
  try {
    const file = await fs.readFile(path.join(UPLOAD_DIR, filename));
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[path.extname(filename).toLowerCase()] || 'application/octet-stream',
      'Content-Length': file.length,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(file);
  } catch { json(res, 404, { error: 'মিডিয়া ফাইল পাওয়া যায়নি।' }); }
}

async function handler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const route = url.pathname;
  if (req.method === 'GET' && route === '/api/health') {
    try {
      db.prepare('SELECT 1').get();
      return json(res, 200, { ok: true, database: 'sqlite', persistentStorage: 'mounted-volume' });
    } catch { return json(res, 503, { ok: false, error: 'SQLite ডাটাবেস প্রস্তুত নয়।' }); }
  }
  if (req.method === 'GET' && route === '/api/store') {
    return json(res, 200, { products: list('product'), banners: list('banner') });
  }
  if (req.method === 'POST' && route === '/api/admin/login') {
    const body = await readJson(req);
    if (!ADMIN_PASSWORD || !SESSION_SECRET) return json(res, 503, { error: 'ADMIN_PASSWORD এবং SESSION_SECRET environment variable সেট করুন।' });
    if (typeof body.password !== 'string' || !safeEqual(body.password, ADMIN_PASSWORD)) return json(res, 401, { error: 'ভুল পাসওয়ার্ড!' });
    return json(res, 200, { token: createToken() });
  }
  if (req.method === 'GET' && route === '/api/admin/messages') {
    if (!adminRequired(req, res)) return;
    return json(res, 200, { messages: list('message') });
  }
  if (req.method === 'POST' && route === '/api/orders') {
    const body = await readJson(req);
    const name = String(body.name || '').trim();
    const phone = String(body.phone || '').trim();
    const productId = String(body.productId || '');
    const msg = String(body.message || '').trim();
    if (!name || name.length > 120 || !phone || phone.length > 40 || msg.length > 2000 || !productId) return json(res, 400, { error: 'নাম, ফোন নম্বর এবং পণ্য নির্বাচন করুন।' });
    createOrder({ id: crypto.randomUUID(), productId, name, phone, msg, time: new Date().toISOString() });
    return json(res, 201, { ok: true });
  }
  if (route.startsWith('/api/admin/')) {
    if (!adminRequired(req, res)) return;
    if (req.method === 'POST' && ['/api/admin/products', '/api/admin/banners'].includes(route)) {
      const body = await readJson(req);
      const isProduct = route.endsWith('/products');
      const name = String(body.name || '').trim();
      const price = String(body.price ?? '').trim();
      const category = String(body.category || 'other');
      if (isProduct && (!name || name.length > 160 || !/^\d+(?:\.\d{1,2})?$/.test(price) || Number(price) < 0 || !['stationery', 'sports', 'office', 'other'].includes(category))) {
        return json(res, 400, { error: 'পণ্যের নাম, ক্যাটাগরি ও সঠিক দাম দিন।' });
      }
      const media = await saveMedia(body.media, req);
      const record = isProduct
        ? { id: crypto.randomUUID(), name, price, category, type: media.type, img: media.url, mediaFile: media.filename }
        : { id: crypto.randomUUID(), type: media.type, url: media.url, mediaFile: media.filename };
      try { addRecord(isProduct ? 'product' : 'banner', record); }
      catch (error) { await deleteMedia(media.filename); throw error; }
      return json(res, 201, { item: record });
    }
    const match = route.match(/^\/api\/admin\/(products|banners|messages)\/([\w-]+)$/);
    if (req.method === 'DELETE' && match) {
      const expectedKind = match[1].slice(0, -1);
      const removed = removeRecord(decodeURIComponent(match[2]), expectedKind);
      if (!removed) return json(res, 404, { error: 'রেকর্ড পাওয়া যায়নি।' });
      if (removed.kind === 'product') await deleteMedia(removed.record.mediaFile);
      if (removed.kind === 'banner') await deleteMedia(removed.record.mediaFile);
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'API route পাওয়া যায়নি।' });
  }
  if (req.method === 'GET' && route.startsWith('/uploads/')) return serveMedia(req, res, route);
  if (req.method === 'GET' && route === '/') {
    const html = await fs.readFile(path.join(ROOT, 'index.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(html);
  }
  return json(res, 404, { error: 'পেজ পাওয়া যায়নি।' });
}

const server = http.createServer((req, res) => {
  handler(req, res).catch(error => {
    console.error(error);
    if (!res.headersSent) json(res, error.status || 500, { error: error.status ? error.message : 'সার্ভারে সমস্যা হয়েছে।' });
    else res.destroy();
  });
});
server.listen(PORT, '0.0.0.0', () => console.log(`MY SHOP (SQLite) listening on 0.0.0.0:${PORT}`));
