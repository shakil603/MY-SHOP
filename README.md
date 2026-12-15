# MY SHOP

বাংলা storefront। Vercel serverless API থেকে Supabase Postgres-এ products/banners/orders এবং Supabase Storage-এ media persist হয়। Browser `localStorage` নয়—একই project-এর সব visitor shared data দেখে। Customer contact details শুধু server-side admin authentication-এর পরে পাওয়া যায়।

## Backend setup

Existing Supabase project ref: `uhlidtzonmpxbbqxmqbd` (`ap-south-1`). SQL migrations are in `supabase/migrations/` and should be applied in order:

1. `0001_myshop_database.sql` creates the store row and atomic mutation RPC. This migration has already been applied to the connected project.
2. `0002_myshop_storage.sql` creates the public `myshop-media` bucket with a 3 MB limit and explicit image/video MIME allowlist. This remains pending until Supabase Storage finishes provisioning.

Set these **server-only** Vercel environment variables for Production and Preview:

- `SUPABASE_URL` — project URL
- `SUPABASE_SERVICE_ROLE_KEY` — secret service-role API key (never expose in browser code)
- `ADMIN_PASSWORD` — admin login password
- `SESSION_SECRET` — random HMAC signing secret

The four variables have already been added as encrypted/sensitive Vercel variables. Redeploy after the Supabase Storage migration is applied. `/api/health` should return `database: supabase-postgres` and `media: supabase-storage` before considering the live backend ready.

Media upload limit is 3 MB. Existing browser `localStorage` content is not automatically imported to the database.
