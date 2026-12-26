-- New security telemetry only. Does not read or copy auth tokens, passwords or cookies.
begin;
set local lock_timeout='10s';
set local statement_timeout='60s';

create table if not exists public.security_events (
  id uuid primary key default gen_random_uuid(),
  occurred_at timestamptz not null default now(),
  auth_user_id uuid references auth.users(id) on delete set null,
  group_id text,
  event_type text not null check(event_type in ('login_success','login_failure','logout_requested','api_denied','ai_requested','ai_completed','ai_failed','rate_limited','audit_viewed')),
  outcome text not null check(outcome in ('success','failure','info')),
  source text not null check(source in ('server','client_reported')),
  ip_address inet,
  browser text not null check(browser in ('Edge','Opera','Firefox','Chrome','Safari','Outro')),
  operating_system text not null check(operating_system in ('Android','iOS','Windows','macOS','Linux','Outro')),
  path text not null check(path in ('/api/auth/login','/api/security-events','/api/ai-investments')),
  request_id uuid not null
);
create index if not exists security_events_user_date_idx on public.security_events(auth_user_id,occurred_at desc);
create index if not exists security_events_date_idx on public.security_events(occurred_at desc);
create index if not exists security_events_request_idx on public.security_events(request_id);

create table if not exists public.security_rate_limits (
  budget_key text not null check(length(budget_key) between 1 and 200),
  minute_bucket timestamptz not null,
  requests integer not null check(requests>0),
  primary key(budget_key,minute_bucket)
);

alter table public.security_events enable row level security;
alter table public.security_rate_limits enable row level security;
revoke all on public.security_events,public.security_rate_limits from public,anon,authenticated,service_role;
grant select,insert on public.security_events to service_role;
-- No client RLS policy, grants or INSERT endpoint for arbitrary event data.
-- Authenticated users query a filtered server API; only configured operators see the whole platform.

create or replace function public.consume_security_budget(p_key text,p_limit integer)
returns boolean language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare consumed integer;
begin
  if p_key is null or length(p_key) not between 1 and 200 or p_limit is null or p_limit not between 1 and 100 then raise exception 'Invalid security budget'; end if;
  insert into public.security_rate_limits(budget_key,minute_bucket,requests)
  values(p_key,date_trunc('minute',now()),1)
  on conflict(budget_key,minute_bucket) do update set requests=public.security_rate_limits.requests+1
    where public.security_rate_limits.requests<p_limit
  returning requests into consumed;
  return consumed is not null;
end;
$$;
revoke all on function public.consume_security_budget(text,integer) from public,anon,authenticated;
grant execute on function public.consume_security_budget(text,integer) to service_role;

create or replace function public.purge_expired_security_events()
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare removed_events bigint; removed_budgets bigint;
begin
  delete from public.security_events where occurred_at<now()-interval '30 days';
  get diagnostics removed_events=row_count;
  delete from public.security_rate_limits where minute_bucket<now()-interval '2 days';
  get diagnostics removed_budgets=row_count;
  return jsonb_build_object('events',removed_events,'budgets',removed_budgets);
end;
$$;
revoke all on function public.purge_expired_security_events() from public,anon,authenticated;
grant execute on function public.purge_expired_security_events() to service_role;
notify pgrst,'reload schema';
commit;
