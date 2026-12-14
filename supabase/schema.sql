-- Run this once in your Supabase project's SQL Editor.
-- This creates the shared store row, server-only RPC and public media bucket.

create table if not exists public.myshop_store (
  key text primary key check (key = 'main'),
  data jsonb not null default '{"products": [], "banners": [], "messages": []}'::jsonb,
  updated_at timestamptz not null default now()
);

insert into public.myshop_store (key)
values ('main')
on conflict (key) do nothing;

alter table public.myshop_store enable row level security;
-- No anon/authenticated policies: all reads/writes go through the server-only service role.

create or replace function public.myshop_mutate(operation text, payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  store_data jsonb;
  changed_list jsonb;
  removed_item jsonb := null;
  found_product jsonb;
begin
  select data into store_data
  from public.myshop_store
  where key = 'main'
  for update;

  if store_data is null then
    raise exception 'Store row is missing; run supabase/schema.sql';
  end if;

  case operation
    when 'add_product' then
      store_data := jsonb_set(store_data, '{products}', (store_data->'products') || jsonb_build_array(payload), true);
    when 'add_banner' then
      store_data := jsonb_set(store_data, '{banners}', (store_data->'banners') || jsonb_build_array(payload), true);
    when 'create_order' then
      select value into found_product
      from jsonb_array_elements(store_data->'products') as entries(value)
      where value->>'id' = payload->>'productId'
      limit 1;
      if found_product is null then
        raise exception 'Product not found';
      end if;
      payload := payload || jsonb_build_object('product', found_product->>'name');
      store_data := jsonb_set(store_data, '{messages}', jsonb_build_array(payload) || (store_data->'messages'), true);
    when 'delete_product' then
      select value into removed_item
      from jsonb_array_elements(store_data->'products') as entries(value)
      where value->>'id' = payload->>'id'
      limit 1;
      if removed_item is null then raise exception 'Record not found'; end if;
      select coalesce(jsonb_agg(value), '[]'::jsonb) into changed_list
      from jsonb_array_elements(store_data->'products') as entries(value)
      where value->>'id' <> payload->>'id';
      store_data := jsonb_set(store_data, '{products}', changed_list, true);
    when 'delete_banner' then
      select value into removed_item
      from jsonb_array_elements(store_data->'banners') as entries(value)
      where value->>'id' = payload->>'id'
      limit 1;
      if removed_item is null then raise exception 'Record not found'; end if;
      select coalesce(jsonb_agg(value), '[]'::jsonb) into changed_list
      from jsonb_array_elements(store_data->'banners') as entries(value)
      where value->>'id' <> payload->>'id';
      store_data := jsonb_set(store_data, '{banners}', changed_list, true);
    when 'delete_message' then
      select value into removed_item
      from jsonb_array_elements(store_data->'messages') as entries(value)
      where value->>'id' = payload->>'id'
      limit 1;
      if removed_item is null then raise exception 'Record not found'; end if;
      select coalesce(jsonb_agg(value), '[]'::jsonb) into changed_list
      from jsonb_array_elements(store_data->'messages') as entries(value)
      where value->>'id' <> payload->>'id';
      store_data := jsonb_set(store_data, '{messages}', changed_list, true);
    else
      raise exception 'Unsupported store operation';
  end case;

  update public.myshop_store
  set data = store_data, updated_at = now()
  where key = 'main';

  return jsonb_build_object('data', store_data, 'removed', removed_item);
end;
$$;

revoke all on function public.myshop_mutate(text, jsonb) from public, anon, authenticated;
grant execute on function public.myshop_mutate(text, jsonb) to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'myshop-media', 'myshop-media', true, 3145728,
  array['image/jpeg','image/png','image/gif','image/webp','image/avif','video/mp4','video/webm','video/ogg','video/quicktime']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;
