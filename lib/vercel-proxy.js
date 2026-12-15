'use strict';

module.exports = async function proxyToPersistentNodeServer(req, res) {
  const backend = (process.env.MYSHOP_BACKEND_URL || '').replace(/\/$/, '');
  if (!backend) {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.end(JSON.stringify({
      error: 'Cloudflare D1 Worker is not connected. Deploy cloudflare/worker.js, then set MYSHOP_BACKEND_URL in Vercel to the workers.dev URL.'
    }));
  }

  try {
    const incomingUrl = new URL(req.url, 'https://my-shop.invalid');
    const target = new URL(`${incomingUrl.pathname}${incomingUrl.search}`, backend);
    const headers = { Accept: req.headers.accept || 'application/json' };
    if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
    if (req.headers.authorization) headers.Authorization = req.headers.authorization;
    const options = { method: req.method, headers, redirect: 'manual' };
    if (!['GET', 'HEAD'].includes(req.method)) {
      if (req.body === undefined || req.body === null) {
        const hasIncomingBody = Number(req.headers['content-length'] || 0) > 0 || Boolean(req.headers['transfer-encoding']);
        if (hasIncomingBody) {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          options.body = Buffer.concat(chunks);
        }
      } else if (Buffer.isBuffer(req.body)) options.body = req.body;
      else if (typeof req.body === 'string') options.body = req.body;
      else options.body = JSON.stringify(req.body);
    }

    const upstream = await fetch(target, options);
    const contentType = upstream.headers.get('content-type');
    if (contentType) res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', upstream.headers.get('cache-control') || 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.statusCode = upstream.status;
    if (req.method === 'HEAD' || upstream.status === 204) return res.end();
    return res.end(Buffer.from(await upstream.arrayBuffer()));
  } catch (error) {
    console.error('MY SHOP backend proxy error:', error.message);
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.end(JSON.stringify({ error: 'Cloudflare Worker-এ সংযোগ করা যায়নি। MYSHOP_BACKEND_URL এবং Worker deployment যাচাই করুন।' }));
  }
};
