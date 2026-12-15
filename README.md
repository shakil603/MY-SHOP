# MY SHOP

বাংলা storefront। Public deployment-এ shared, persistent data রাখার জন্য **Cloudflare Workers + D1 (SQLite) + R2** backend ব্যবহার করা হয়। Vercel শুধু frontend এবং একই-origin API proxy চালায়; browser storage-এ অর্ডার/পণ্য রাখা হয় না।

## Cloudflare backend সেটআপ

Cloudflare account-এ `wrangler` CLI দিয়ে একবার backend তৈরি করুন। (Arena-তে Cloudflare deployment connector নেই, তাই Cloudflare account-এ এই bootstrap command-গুলো চালাতে হবে।)

```sh
npx wrangler login
npx wrangler d1 create my-shop-db
```

`d1 create` থেকে পাওয়া database ID `cloudflare/wrangler.toml`-এর `database_id`-তে বসান। এরপর চালান:

```sh
npx wrangler r2 bucket create my-shop-media
npx wrangler d1 migrations apply my-shop-db --remote --config cloudflare/wrangler.toml
npx wrangler secret put ADMIN_PASSWORD --config cloudflare/wrangler.toml
npx wrangler secret put SESSION_SECRET --config cloudflare/wrangler.toml
npx wrangler deploy --config cloudflare/wrangler.toml
```

দুটি `secret put` command চালালে terminal prompt-এ নিজের শক্তিশালী admin password এবং `openssl rand -base64 48` দিয়ে তৈরি random session secret দিন। Secret source code বা chat-এ রাখবেন না। `wrangler deploy` শেষে পাওয়া `workers.dev` URL backend URL।

## Vercel frontend যুক্ত করুন

Vercel project-এর Environment Variables-এ `MYSHOP_BACKEND_URL` নামে ওই Worker URL (যেমন `https://my-shop-api.<account>.workers.dev`) যোগ করে production redeploy করুন। Vercel connector এখন যুক্ত থাকলে project-এর **Settings → Environment Variables** থেকেও সেটি যোগ করা যায়। Vercel-এর API functions request Worker-এ proxy করবে; Worker D1-এ records ও R2-তে media রাখবে। `/api/health`-এ `{ "ok": true, "database": "cloudflare-d1", "media": "r2" }` এলে সংযোগ ঠিক।

Worker code ও D1 migration এই repository-তে আছে: `cloudflare/worker.js`, `cloudflare/migrations/0001_initial.sql`। Upload limit ৩ MB। Product/banner media public URL-এ পরিবেশন হয়; গ্রাহকের নাম, ফোন ও অর্ডার শুধু admin-authenticated API-তে ফেরত আসে।

## গুরুত্বপূর্ণ

- Vercel serverless filesystem স্থায়ী নয়; তাই D1/R2 ছাড়া শুধু Vercel-এ স্থায়ী shared storage সম্ভব নয়।
- Vercel `MYSHOP_BACKEND_URL` না পেলে API setup নির্দেশনাসহ 503 দেবে; Worker URL ভুল বা unavailable হলে proxy 502 দেবে।
- `wrangler d1 migrations apply` এবং `wrangler r2 bucket create` প্রতিটি নতুন Cloudflare account/environment-এ একবার করতে হবে।
- আগের browser `localStorage`-এর data নতুন D1-এ স্বয়ংক্রিয়ভাবে আসবে না।
