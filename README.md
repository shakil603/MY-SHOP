# MY SHOP

বাংলা storefront, Vercel serverless API, Supabase Postgres/Storage persistent backend। কোড MIT লাইসেন্সে; API implementation Node.js built-ins ব্যবহার করে।

## Vercel-এ চালু করুন (production)

সাইট static hosting-এ deploy হলেও API function deploy হয় `/api/[...route].js` থেকে। Shared/persistent product, banner, media ও order data-র জন্য Supabase project configure করতে হবে:

1. Supabase-এ একটি project তৈরি করুন। SQL Editor-এ `supabase/schema.sql`-এর সম্পূর্ণ SQL চালান। এটি store table, atomic mutation RPC এবং public media bucket বানাবে।
2. Vercel Project → **Settings → Environment Variables**-এ নিচের variable-গুলো যোগ করুন (Production, Preview—যেখানে deploy করবেন):
   - `SUPABASE_URL` — Project URL (`https://….supabase.co`)
   - `SUPABASE_SERVICE_ROLE_KEY` — Project-এর server-only `service_role` key। কখনো frontend/`NEXT_PUBLIC_` variable-এ দেবেন না।
   - `ADMIN_PASSWORD` — শক্তিশালী অ্যাডমিন পাসওয়ার্ড
   - `SESSION_SECRET` — দীর্ঘ, random secret; যেমন `openssl rand -base64 48` দিয়ে তৈরি করুন
3. Vercel-এ নতুন deploy দিন। `/api/health` খুলে `ok: true` দেখুন; `/api/store`-এ `products` ও `banners` JSON আসবে।

Supabase সেট না করা থাকলে API এখন আর 404 দেবে না: `/api/health` এবং storefront API স্পষ্ট setup নির্দেশনাসহ 503 দেবে। Public API শুধু পণ্য ও ব্যানার ফেরত দেয়; গ্রাহকের অর্ডার ও যোগাযোগের তথ্য অ্যাডমিন লগইন ছাড়া দেখা যায় না। Media bucket-এ public media URL থাকে, কিন্তু uploads/deletes শুধু server-side service role করতে পারে। Upload limit Vercel function request limit মেনে ৩ MB।

### Local development

`ADMIN_PASSWORD='local-password' PORT=3000 npm start` দিয়ে পুরোনো local JSON-backed Node server চালানো যায়। Local server-এর `data/` ও `uploads/` filesystem-এ থাকে; Vercel deployment-এ ওই ephemeral filesystem ব্যবহার করা হয় না—সেখানে Supabase backend-ই authoritative।

## Troubleshooting

- `/api/health` 503 হলে response-এর message অনুসারে environment variable/schema যাচাই করুন।
- SQL Editor-এ schema চালানো এবং environment variable যোগ করার পর Vercel-এ redeploy করুন।
- `SUPABASE_SERVICE_ROLE_KEY` কখনো public করবেন না। পুরোনো Vercel deploy-এ static `index.html` ছিল, তাই `/api/store` 404 হচ্ছিল; নতুন `api/[...route].js` function deploy হলে সেই endpoint resolve হবে।
