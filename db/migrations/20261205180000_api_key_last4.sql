-- The last four characters of an API key, shown next to its prefix in
-- Settings so a key can be recognised. The key itself is still only stored
-- as a SHA-256 hash (see 20261119090000_public_api.sql, which creates
-- api_keys and must run first).
--
-- Additive. This adds one column to api_keys and does not rewrite any
-- existing account, envelope or signing table. A row created before the
-- ending was kept (none, unless a key was inserted by hand) is shown as
-- "----" because that ending was never stored.

alter table public.api_keys
  add column if not exists key_last4 text;

update public.api_keys
  set key_last4 = '----'
  where key_last4 is null;

alter table public.api_keys
  alter column key_last4 set not null;

alter table public.api_keys
  drop constraint if exists api_keys_key_last4_len;

alter table public.api_keys
  add constraint api_keys_key_last4_len
    check (char_length(key_last4) = 4);
