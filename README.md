# MY SHOP

MY SHOP is a responsive storefront with a small Vercel serverless API. Public product and banner data is stored in Supabase Postgres; uploaded product and banner media is stored in Supabase Storage. Customer enquiries are only returned by the authenticated admin endpoint.

## Current project status

- The Vercel project was deleted. The GitHub repository and Supabase project were not deleted, but there is no active Vercel deployment until the project is recreated and connected to this repository.
- The connected Supabase project's database, REST API, and Storage are healthy. The `myshop_store` row, `myshop_mutate` function, and `myshop-media` bucket are present.
- The store currently has **0 products, 0 banners, and 0 enquiries**. No sample/demo catalog records are seeded. The four category choices in the admin form are fixed category options, not sample products.
- The unused generated hero image from the abandoned redesign was removed.

## Deploy to Vercel

1. Create a Vercel project by importing `shakil603/MY-SHOP` from GitHub. Use the repository root; the site is a static `index.html` storefront plus Vercel API routes under `api/`.
2. Add the following variables to both **Production** and **Preview** environments. Get the Supabase URL and service-role key from the Supabase project settings. Use strong, unique values for the two application secrets.
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY` — secret; never expose it to browser code.
   - `ADMIN_PASSWORD` — strong admin password.
   - `SESSION_SECRET` — long, random secret used to sign admin sessions.
3. Deploy, then verify `GET /api/health`. A healthy response reports `database: supabase-postgres` and `media: supabase-storage`.

Do not paste secret values into Git, source files, or this README.

## Supabase setup

The connected project is `uhlidtzonmpxbbqxmqbd` in `ap-south-1`. For a new Supabase project, apply the SQL files in order:

1. `supabase/migrations/0001_myshop_database.sql` creates the private store row and atomic mutation function.
2. `supabase/migrations/0002_myshop_storage.sql` creates the public-read `myshop-media` bucket with a 3 MB limit and an explicit image/video MIME allowlist.
3. `supabase/migrations/0003_harden_store_mutation.sql` hardens the function search path, preserves item order on deletes, and avoids returning the full store record from mutations. It is also the upgrade migration for projects that already applied the original database migration. Upload and delete operations still require the server-side service-role key.

The public bucket is intentional so storefront product/banner media can load without a visitor login. Only authenticated admin actions go through the Vercel API to upload, change, or delete media.

## Store admin

Open **Admin** in the fixed bottom navigation and sign in with `ADMIN_PASSWORD`. The admin studio can add products, upload banner media, and review or delete customer enquiries. Uploads are limited to 3 MB. Existing browser `localStorage` data is not automatically imported; this application uses the Supabase-backed API.

## Build and checks

The compiled `tailwind.css` is checked in so the static storefront does not depend on the Tailwind CDN at runtime. If you change Tailwind utility classes in `index.html`, rebuild that file with:

```sh
npm run build:css
```

Run the API tests with:

```sh
npm test
```
