insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('myshop-media', 'myshop-media', true, 3145728,
  array['image/jpeg','image/png','image/gif','image/webp','image/avif','video/mp4','video/webm','video/ogg','video/quicktime'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
