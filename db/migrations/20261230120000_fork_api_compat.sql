-- Makes this fork's original public API and SignuDoc v0.10.0's public API
-- share one database.
--
-- Production already has the fork tables from 20261119090000_public_api.sql
-- and 20261205180000_api_key_last4.sql: api_keys.key_prefix, webhook secrets
-- in the clear, and webhook_deliveries.event / payload jsonb.
-- A fresh install runs the v0.10.0 migrations first, which create the
-- upstream columns instead.
--
-- This migration only adds missing columns and fills them from the columns
-- that are already there. It does not drop the fork's columns, rewrite
-- envelopes, or change signing rows. Existing sud_ keys and the webhook
-- Bernie already receives keep working.

-- api_keys: keep both the fork names and the v0.10.0 names.
alter table public.api_keys
  add column if not exists prefix text,
  add column if not exists key_prefix text,
  add column if not exists key_last4 text,
  add column if not exists scope text,
  add column if not exists expires_at bigint;

update public.api_keys
  set prefix = coalesce(prefix, key_prefix, 'sud_')
  where prefix is null;

update public.api_keys
  set key_prefix = coalesce(key_prefix, prefix, 'sud_')
  where key_prefix is null;

update public.api_keys
  set key_last4 = coalesce(key_last4, '----')
  where key_last4 is null;

update public.api_keys
  set scope = 'write'
  where scope is null;

alter table public.api_keys
  alter column prefix set not null,
  alter column key_prefix set not null,
  alter column key_last4 set not null,
  alter column scope set not null;

alter table public.api_keys
  alter column key_prefix set default '',
  alter column key_last4 set default '----',
  alter column scope set default 'write';

create or replace function public.signudoc_api_keys_compat()
returns trigger language plpgsql as $$
begin
  new.prefix := coalesce(new.prefix, new.key_prefix, 'sud_');
  new.key_prefix := coalesce(nullif(new.key_prefix, ''), new.prefix);
  new.key_last4 := coalesce(new.key_last4, '----');
  new.scope := coalesce(new.scope, 'write');
  return new;
end $$;

drop trigger if exists api_keys_compat on public.api_keys;
create trigger api_keys_compat
  before insert or update on public.api_keys
  for each row execute function public.signudoc_api_keys_compat();

alter table public.api_keys
  drop constraint if exists api_keys_scope_check;

alter table public.api_keys
  add constraint api_keys_scope_check
    check (scope in ('read', 'write'));

-- webhook_endpoints: fork rows are marked legacy so they keep the
-- signudoc-signature delivery Bernie already checks. New endpoints made in
-- Settings use the v0.10.0 Standard Webhooks delivery.
alter table public.webhook_endpoints
  add column if not exists user_id text,
  add column if not exists secret text,
  add column if not exists active boolean,
  add column if not exists description text,
  add column if not exists secret_encrypted text,
  add column if not exists previous_secret_encrypted text,
  add column if not exists previous_secret_expires_at bigint,
  add column if not exists events text[],
  add column if not exists enabled boolean,
  add column if not exists created_by text,
  add column if not exists updated_at bigint,
  add column if not exists legacy boolean;

update public.webhook_endpoints
  set
    legacy = coalesce(legacy, secret is not null),
    active = coalesce(active, enabled, true),
    enabled = coalesce(enabled, active, true),
    events = coalesce(
      events,
      array['envelope.completed', 'envelope.declined', 'envelope.voided']::text[]
    ),
    description = coalesce(description, ''),
    updated_at = coalesce(updated_at, created_at, extract(epoch from now())::bigint),
    created_by = coalesce(created_by, user_id)
  where true;

alter table public.webhook_endpoints
  alter column legacy set default false,
  alter column enabled set default true,
  alter column active set default true,
  alter column description set default '',
  alter column events set default array['envelope.completed', 'envelope.declined', 'envelope.voided']::text[];

update public.webhook_endpoints set legacy = false where legacy is null;
update public.webhook_endpoints set enabled = true where enabled is null;
update public.webhook_endpoints set active = true where active is null;
update public.webhook_endpoints set description = '' where description is null;
update public.webhook_endpoints
  set events = array['envelope.completed', 'envelope.declined', 'envelope.voided']::text[]
  where events is null;
update public.webhook_endpoints
  set updated_at = coalesce(created_at, extract(epoch from now())::bigint)
  where updated_at is null;

alter table public.webhook_endpoints
  alter column legacy set not null,
  alter column enabled set not null,
  alter column description set not null,
  alter column events set not null,
  alter column updated_at set not null;

-- Legacy endpoints keep the secret in `secret` and have no encrypted copy.
alter table public.webhook_endpoints
  alter column secret_encrypted drop not null;

-- webhook_deliveries: keep event/payload for the fork sender, and add the
-- v0.10.0 columns. payload becomes text so a retry sends the same bytes.
alter table public.webhook_deliveries
  add column if not exists event text,
  add column if not exists event_type text,
  add column if not exists audit_event_id text,
  add column if not exists signer_id text,
  add column if not exists locked_until bigint,
  add column if not exists updated_at bigint;

do $$
declare
  payload_type text;
begin
  select data_type into payload_type
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'webhook_deliveries'
    and column_name = 'payload';

  if payload_type = 'jsonb' then
    alter table public.webhook_deliveries
      alter column payload type text using payload::text;
  end if;
end $$;

update public.webhook_deliveries
  set
    event = coalesce(event, event_type),
    event_type = coalesce(event_type, event),
    updated_at = coalesce(updated_at, created_at, extract(epoch from now())::bigint)
  where true;

alter table public.webhook_deliveries
  alter column updated_at set default (extract(epoch from now())::bigint);

update public.webhook_deliveries
  set updated_at = extract(epoch from now())::bigint
  where updated_at is null;

alter table public.webhook_deliveries
  alter column updated_at set not null;
