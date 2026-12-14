'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const UPLOAD_DIR = path.join(ROOT, 'uploads');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const PORT = Number(process.env.PORT || 3000);
const MAX_BODY = 18 * 1024 * 1024;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const sessions = new Map();
let writeQueue = Promise.resolve();

async function ensureStore() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  try { await fs.access(STORE_FILE); }
  catch { await fs.writeFile(STORE_FILE, JSON.stringify({ products: [], banners: [], messages: [] }, null, 2)); }
}
async function readStore() {
  await ensureStore();
  try { return JSON.parse(await fs.readFile(STORE_FILE, 'utf8')); }
  catch { throw new Error('Store database is unreadable; inspect data/store.json before restarting.'); }
}
function withStore(mutator) {
  const task = writeQueue.then(async () => {
    const store = await readStore();
    const result = await mutator(store);
    const temp = `${STORE_FILE}.${process.pid}.tmp`;
    await fs.writeFile(temp, JSON.stringify(store, null, 2));
    await fs.rename(temp, STORE_FILE);
    return result;
  });
  // Keep the queue usable after an individual request fails.
  writeQueue = task.then(() => undefined, () => undefined);
  return task;
}
function send(res, status, data, headers = {}) {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data));
  res.writeHead(status, { 'Content-Type': Buffer.isBuffer(data) ? (headers['Content-Type'] || 'application/octet-stream') : 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(body);
}
function json(res, status, data) { send(res, status, data); }
async function bodyJson(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('Request is too large (18 MB maximum).'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('Invalid JSON request.'), { status: 400 }); }
}
function isAdmin(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  return Boolean(token && sessions.has(token));
}
function requireAdmin(req, res) {
  if (!isAdmin(req)) { json(res, 401, { error: 'অ্যাডমিন হিসেবে প্রবেশ করুন।' }); return false; }
  return true;
}
async function saveMedia(dataUrl) {
  const match = /^data:(image\/(?:jpeg|png|gif|webp|avif)|video\/(?:mp4|webm|ogg|quicktime));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!match) throw Object.assign(new Error('Only JPG, PNG, GIF, WebP, AVIF, MP4, WebM, OGG and MOV files are supported.'), { status: 400 });
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > 12 * 1024 * 1024) throw Object.assign(new Error('ছবির/ভিডিওর সর্বোচ্চ সাইজ ১২ MB।'), { status: 413 });
  const ext = ({ 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp', 'image/avif': '.avif', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/ogg': '.ogv', 'video/quicktime': '.mov' })[match[1]];
  const filename = `${crypto.randomUUID()}${ext}`;
  await fs.writeFile(path.join(UPLOAD_DIR, filename), bytes, { flag: 'wx' });
  return { url: `/uploads/${filename}`, type: match[1].startsWith('video/') ? 'video' : 'image' };
}
async function removeMedia(url) {
  if (typeof url === 'string' && /^\/uploads\/[\w-]+\.(?:jpg|png|gif|webp|avif|mp4|webm|ogv|mov)$/.test(url)) {
    await fs.rm(path.join(UPLOAD_DIR, path.basename(url)), { force: true });
  }
}

async function handler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const route = url.pathname;
  if (req.method === 'GET' && route === '/api/store') {
    const store = await readStore();
    return json(res, 200, { products: store.products, banners: store.banners });
  }
  if (req.method === 'POST' && route === '/api/admin/login') {
    const { password } = await bodyJson(req);
    if (!ADMIN_PASSWORD) return json(res, 503, { error: 'সার্ভারে ADMIN_PASSWORD সেট করা নেই। ডিপ্লয়মেন্ট কনফিগারেশন দেখুন।' });
    if (typeof password !== 'string' || password.length !== ADMIN_PASSWORD.length || !crypto.timingSafeEqual(crypto.createHash('sha256').update(password).digest(), crypto.createHash('sha256').update(ADMIN_PASSWORD).digest())) return json(res, 401, { error: 'ভুল পাসওয়ার্ড!' });
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, Date.now());
    return json(res, 200, { token });
  }
  if (req.method.startsWith('GET') && route === '/api/admin/messages') {
    if (!requireAdmin(req, res)) return;
    return json(res, 200, { messages: (await readStore()).messages });
  }
  if (req.method === 'POST' && route === '/api/orders') {
    const data = await bodyJson(req);
    const name = String(data.name || '').trim();
    const phone = String(data.phone || '').trim();
    const productId = String(data.productId || '');
    const message = String(data.message || '').trim();
    if (!name || name.length > 120 || !phone || phone.length > 40 || message.length > 2000 || !productId) return json(res, 400, { error: 'নাম, সঠিক ফোন নম্বর এবং পণ্য নির্বাচন করুন।' });
    const created = await withStore(store => {
      const product = store.products.find(item => item.id === productId);
      if (!product) throw Object.assign(new Error('পণ্যটি আর পাওয়া যাচ্ছে না।'), { status: 404 });
      store.messages.unshift({ id: crypto.randomUUID(), productId, product: product.name, name, phone, msg: message, time: new Date().toISOString() });
      return { ok: true };
    });
    return json(res, 201, created);
  }
  if (route.startsWith('/api/admin/')) {
    if (!requireAdmin(req, res)) return;
    if (req.method === 'POST' && (route === '/api/admin/products' || route === '/api/admin/banners')) {
      const data = await bodyJson(req);
      const isProduct = route.endsWith('/products');
      const name = String(data.name || '').trim();
      const price = String(data.price ?? '').trim();
      const category = String(data.category || 'other');
      if (isProduct && (!name || name.length > 160 || !/^\d+(?:\.\d{1,2})?$/.test(price) || Number(price) < 0 || !['stationery', 'sports', 'office', 'other'].includes(category))) return json(res, 400, { error: 'পণ্যের নাম, ক্যাটাগরি ও সঠিক দাম দিন।' });
      const media = await saveMedia(data.media);
      const item = isProduct
        ? { id: crypto.randomUUID(), name, price, category, type: media.type, img: media.url }
        : { id: crypto.randomUUID(), type: media.type, url: media.url };
      await withStore(store => (isProduct ? store.products : store.banners).unshift(item));
      return json(res, 201, { item });
    }
    const match = route.match(/^\/api\/admin\/(products|banners|messages)\/([\w-]+)$/);
    if (req.method === 'DELETE' && match) {
      const [, type, id] = match;
      await withStore(async store => {
        const collection = type === 'products' ? store.products : type === 'banners' ? store.banners : store.messages;
        const index = collection.findIndex(item => item.id === id);
        if (index < 0) throw Object.assign(new Error('রেকর্ড পাওয়া যায়নি।'), { status: 404 });
        const [removed] = collection.splice(index, 1);
        if (type === 'products') await removeMedia(removed.img);
        if (type === 'banners') await removeMedia(removed.url);
      });
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'API route not found.' });
  }
  if (req.method === 'GET' && route.startsWith('/uploads/')) {
    const filename = path.basename(route);
    if (filename !== route.slice('/uploads/'.length)) return json(res, 404, { error: 'Not found.' });
    try {
      const file = await fs.readFile(path.join(UPLOAD_DIR, filename));
      const ext = path.extname(filename).toLowerCase();
      const types = { '.jpg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg', '.mov': 'video/quicktime' };
      return send(res, 200, file, { 'Content-Type': types[ext] || 'application/octet-stream', 'Cache-Control': 'public, max-age=31536000, immutable' });
    } catch { return json(res, 404, { error: 'Media not found.' }); }
  }
  if (req.method === 'GET' && route === '/') {
    const html = await fs.readFile(path.join(ROOT, 'index.html'));
    return send(res, 200, html, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  }
  return json(res, 404, { error: 'Not found.' });
}

ensureStore().then(() => {
  http.createServer((req, res) => handler(req, res).catch(error => {
    console.error(error);
    if (!res.headersSent) json(res, error.status || 500, { error: error.status ? error.message : 'সার্ভারে সমস্যা হয়েছে।' });
    else res.destroy();
  })).listen(PORT, '0.0.0.0', () => console.log(`MY SHOP server listening on 0.0.0.0:${PORT}`));
}).catch(error => { console.error(error); process.exit(1); });
