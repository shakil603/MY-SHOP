# MY SHOP

A polished, responsive storefront for a considered collection of everyday essentials. The Vercel API stores products, collection imagery, and customer enquiries in Supabase Postgres and Supabase Storage. Customer contact details are available only through the authenticated store studio.

## Supabase and Vercel

The connected Supabase project is `uhlidtzonmpxbbqxmqbd` in `ap-south-1`. SQL setup lives in `supabase/migrations/`:

- `0001_myshop_database.sql` creates the store row and atomic mutation function.
- `0002_myshop_storage.sql` creates the public `myshop-media` bucket with a 3 MB limit and a defined image/video MIME allowlist.

Both migrations have been applied to the connected project. Vercel has the required Production and Preview environment variables set as encrypted or sensitive values: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_PASSWORD`, and `SESSION_SECRET`. Keep all secret values server-side.

`GET /api/health` checks both the Postgres store row and the Storage bucket. A healthy response includes `database: supabase-postgres` and `media: supabase-storage`.

## Store studio

Open **Store admin** in the footer and sign in with the configured admin password. Add products, collection photos/videos, and review customer enquiries there. Media uploads are limited to 3 MB. Existing browser `localStorage` content is not automatically imported into Supabase.
