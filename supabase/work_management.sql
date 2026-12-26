-- Apply AFTER schema.sql, time_entries.sql and identity_permissions.sql.
-- Review docs/work-management.md and validate in staging before production.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '60s';

-- Fail closed if the earlier identity hardening has not been installed.
do $$
declare field text;
begin
  if has_table_privilege('authenticated','public.profiles','INSERT,DELETE,TRUNCATE')
    or has_any_column_privilege('anon','public.profiles','INSERT,UPDATE') then
    raise exception 'Apply and validate identity_permissions.sql before work_management.sql.';
  end if;
  foreach field in array array['id','app_user_id','email','group_id','group_name','role'] loop
    if has_column_privilege('authenticated','public.profiles',field,'UPDATE') then
      raise exception 'Authorization fields in profiles are still client-writable.';
    end if;
  end loop;
  if position('raw_app_meta_data' in pg_get_functiondef('public.create_profile_for_new_user()'::regprocedure)) = 0 then
    raise exception 'Administrative profile provisioning is required.';
  end if;
end;
$$;

alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in ('master', 'manager', 'member'));
-- Wallet IDs must identify one provisioned person, never two accounts.
create unique index if not exists profiles_app_user_identity_idx on public.profiles(app_user_id) where app_user_id is not null;

create table if not exists public.work_manager_assignments (
  manager_id uuid not null references public.profiles(id),
  worker_id uuid not null references public.profiles(id),
  group_id text not null references public.finance_groups(id),
  can_adjust boolean not null default false,
  can_pay boolean not null default false,
  assigned_by uuid not null references public.profiles(id),
  updated_at timestamptz not null default now(),
  primary key (manager_id, worker_id),
  check (manager_id <> worker_id)
);

create table if not exists public.work_hour_payments (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  work_entry_id text not null unique references public.time_entries(id),
  worker_id uuid not null references public.profiles(id),
  group_id text not null references public.finance_groups(id),
  paid_by uuid not null references public.profiles(id),
  amount numeric(14,2) not null check (amount > 0),
  currency text not null check (currency in ('EUR','BRL','USD')),
  paid_on date not null,
  method text not null check (length(btrim(method)) between 1 and 80),
  reference text not null check (length(btrim(reference)) between 1 and 200),
  entry_snapshot jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.work_hour_audit (
  id uuid primary key default gen_random_uuid(),
  group_id text not null references public.finance_groups(id),
  worker_id uuid not null references public.profiles(id),
  actor_id uuid not null references public.profiles(id),
  work_entry_id text,
  action text not null,
  reason text,
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz not null default now()
);
create index if not exists work_assignments_worker_idx on public.work_manager_assignments(worker_id);
create index if not exists work_audit_group_idx on public.work_hour_audit(group_id, created_at desc);

create or replace function public.can_access_worker_hours(p_worker uuid, p_group text, p_permission text default 'view')
returns boolean language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select exists (
    select 1 from public.profiles actor
    join public.profiles worker on worker.id = p_worker and worker.group_id = actor.group_id
    where actor.id = auth.uid() and actor.group_id = p_group
      and (p_permission = 'view' and actor.id = worker.id
        or actor.id <> worker.id and (
          actor.role = 'master'
          or actor.role = 'manager' and exists (
            select 1 from public.work_manager_assignments a
            where a.manager_id = actor.id and a.worker_id = worker.id and a.group_id = p_group
              and (p_permission = 'view' or p_permission = 'adjust' and a.can_adjust or p_permission = 'pay' and a.can_pay)
          )
        ))
  );
$$;
revoke all on function public.can_access_worker_hours(uuid,text,text) from public, anon;
grant execute on function public.can_access_worker_hours(uuid,text,text) to authenticated;

alter table public.work_manager_assignments enable row level security;
alter table public.work_hour_payments enable row level security;
alter table public.work_hour_audit enable row level security;
revoke all on public.work_manager_assignments, public.work_hour_payments, public.work_hour_audit from public, anon, authenticated;
grant select on public.work_manager_assignments, public.work_hour_payments, public.work_hour_audit to authenticated;

drop policy if exists "Work assignments visible to involved users" on public.work_manager_assignments;
create policy "Work assignments visible to involved users" on public.work_manager_assignments for select to authenticated
using (auth.uid() = manager_id or auth.uid() = worker_id or exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'master' and p.group_id = work_manager_assignments.group_id));
drop policy if exists "Work payments scoped" on public.work_hour_payments;
create policy "Work payments scoped" on public.work_hour_payments for select to authenticated using (public.can_access_worker_hours(worker_id, group_id));
drop policy if exists "Work audit scoped" on public.work_hour_audit;
create policy "Work audit scoped" on public.work_hour_audit for select to authenticated using (public.can_access_worker_hours(worker_id, group_id));

-- A restrictive boundary also constrains any older permissive time policies.
alter table public.time_entries enable row level security;
drop policy if exists "Managed hours read" on public.time_entries;
create policy "Managed hours read" on public.time_entries for select to authenticated
using (public.can_access_worker_hours(auth_user_id, group_id));
drop policy if exists "Managed hours read boundary" on public.time_entries;
create policy "Managed hours read boundary" on public.time_entries as restrictive for select to authenticated
using (public.can_access_worker_hours(auth_user_id, group_id));
drop policy if exists "Work owner insert boundary" on public.time_entries;
create policy "Work owner insert boundary" on public.time_entries as restrictive for insert to authenticated
with check (auth.uid() = auth_user_id and exists (select 1 from public.profiles p where p.id = auth.uid() and p.app_user_id = time_entries.app_user_id and p.group_id = time_entries.group_id));
drop policy if exists "Work owner update boundary" on public.time_entries;
create policy "Work owner update boundary" on public.time_entries as restrictive for update to authenticated
using (auth.uid() = auth_user_id) with check (auth.uid() = auth_user_id);
drop policy if exists "Work owner delete boundary" on public.time_entries;
create policy "Work owner delete boundary" on public.time_entries as restrictive for delete to authenticated using (auth.uid() = auth_user_id);

create or replace function public.guard_managed_work_entry()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare owner_profile public.profiles%rowtype;
begin
  if tg_op <> 'INSERT' then
    if exists (select 1 from public.work_hour_payments where work_entry_id = old.id) then
      raise exception 'Horas já pagas não podem ser alteradas ou excluídas.';
    end if;
    if tg_op = 'DELETE' then return old; end if;
    if (new.id, new.auth_user_id, new.app_user_id, new.group_id, new.created_at)
       is distinct from (old.id, old.auth_user_id, old.app_user_id, old.group_id, old.created_at) then
      raise exception 'A identidade e a autoria do registro não podem mudar.';
    end if;
  end if;
  select * into owner_profile from public.profiles where id = new.auth_user_id;
  if not found or new.group_id <> owner_profile.group_id or new.app_user_id is distinct from owner_profile.app_user_id then
    raise exception 'O registro não corresponde ao usuário e grupo.';
  end if;
  new.user_name := owner_profile.name;
  if new.clock_in_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     or new.clock_out_time is not null and (new.clock_out_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or new.clock_out_time <= new.clock_in_time)
     or new.interval_minutes < 0
     or new.clock_out_time is not null and new.interval_minutes >= extract(epoch from (new.clock_out_time::time - new.clock_in_time::time))/60
     or coalesce(new.hourly_rate,0) < 0 or coalesce(new.daily_rate,0) < 0 then
    raise exception 'Confira entrada, saída, intervalo e valores das horas.';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_managed_work_entry() from public, anon, authenticated;
drop trigger if exists guard_managed_work_entry on public.time_entries;
create trigger guard_managed_work_entry before insert or update or delete on public.time_entries for each row execute function public.guard_managed_work_entry();

create or replace function public.audit_managed_work_entry()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare row_data public.time_entries%rowtype;
begin
  if tg_op = 'DELETE' then row_data := old; else row_data := new; end if;
  if auth.uid() is not null then
    insert into public.work_hour_audit(group_id,worker_id,actor_id,work_entry_id,action,reason,before_data,after_data)
    values (row_data.group_id,row_data.auth_user_id,auth.uid(),row_data.id,lower(tg_op),
      nullif(current_setting('euroap.work_reason', true),''),
      case when tg_op <> 'INSERT' then to_jsonb(old) end,
      case when tg_op <> 'DELETE' then to_jsonb(new) end);
  end if;
  return null;
end;
$$;
revoke all on function public.audit_managed_work_entry() from public, anon, authenticated;
drop trigger if exists audit_managed_work_entry on public.time_entries;
create trigger audit_managed_work_entry after insert or update or delete on public.time_entries for each row execute function public.audit_managed_work_entry();

create or replace function public.work_management_roster()
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare actor public.profiles%rowtype;
begin
  select * into actor from public.profiles where id = auth.uid();
  if not found or actor.role not in ('master','manager') then raise exception 'Acesso restrito à gerência.'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'appUserId',p.app_user_id,'name',p.name,'role',p.role,'groupId',p.group_id))
    from public.profiles p where p.group_id = actor.group_id
      and (actor.role = 'master' or p.id = actor.id or public.can_access_worker_hours(p.id,p.group_id))), '[]'::jsonb);
end;
$$;

create or replace function public.assign_work_manager(p_manager uuid, p_worker uuid, p_can_adjust boolean, p_can_pay boolean, p_remove boolean default false)
returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare actor public.profiles%rowtype; manager public.profiles%rowtype; worker public.profiles%rowtype; previous jsonb;
begin
  select * into actor from public.profiles where id = auth.uid();
  if not found or actor.role <> 'master' then raise exception 'Somente o master define os vínculos.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('work-management:' || actor.group_id,0));
  select * into manager from public.profiles where id = p_manager;
  select * into worker from public.profiles where id = p_worker;
  if manager.id is null or worker.id is null or manager.group_id <> actor.group_id or worker.group_id <> actor.group_id
    or p_manager = p_worker or worker.role = 'master' or (not p_remove and manager.role <> 'manager') then raise exception 'Vínculo inválido para este grupo.'; end if;
  select to_jsonb(a) into previous from public.work_manager_assignments a where manager_id = p_manager and worker_id = p_worker;
  if p_remove then delete from public.work_manager_assignments where manager_id = p_manager and worker_id = p_worker;
  else
    insert into public.work_manager_assignments(manager_id,worker_id,group_id,can_adjust,can_pay,assigned_by)
    values(p_manager,p_worker,actor.group_id,p_can_adjust,p_can_pay,actor.id)
    on conflict(manager_id,worker_id) do update set can_adjust=excluded.can_adjust,can_pay=excluded.can_pay,assigned_by=excluded.assigned_by,updated_at=now();
  end if;
  insert into public.work_hour_audit(group_id,worker_id,actor_id,action,before_data,after_data)
  values(actor.group_id,p_worker,actor.id,case when p_remove then 'assignment_removed' else 'assignment_saved' end,previous,
    case when not p_remove then jsonb_build_object('manager_id',p_manager,'can_adjust',p_can_adjust,'can_pay',p_can_pay) end);
end;
$$;

create or replace function public.set_work_manager_role(p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare actor public.profiles%rowtype; target public.profiles%rowtype;
begin
  select * into actor from public.profiles where id=auth.uid();
  if not found or actor.role <> 'master' or p_role is null or p_role not in ('member','manager') then raise exception 'Alteração de cargo não autorizada.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('work-management:' || actor.group_id,0));
  select * into target from public.profiles where id=p_user for update;
  if not found or target.id=actor.id or target.role='master' or target.group_id<>actor.group_id then raise exception 'Usuário inválido para este grupo.'; end if;
  update public.profiles set role=p_role where id=p_user;
  if p_role='member' then delete from public.work_manager_assignments where manager_id=p_user; end if;
  insert into public.work_hour_audit(group_id,worker_id,actor_id,action,before_data,after_data)
  values(actor.group_id,p_user,actor.id,'role_changed',jsonb_build_object('role',target.role),jsonb_build_object('role',p_role));
end;
$$;

create or replace function public.adjust_managed_work_entry(p_id text, p_expected_updated_at timestamptz, p_clock_in text, p_clock_out text, p_interval integer, p_payment_type text, p_rate numeric, p_reason text)
returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare actor public.profiles%rowtype; entry public.time_entries%rowtype; in_instant timestamptz; out_instant timestamptz;
begin
  select * into actor from public.profiles where id=auth.uid();
  if not found then raise exception 'Sessão inválida.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('work-management:' || actor.group_id,0));
  select * into entry from public.time_entries where id=p_id for update;
  if not found or not public.can_access_worker_hours(entry.auth_user_id,entry.group_id,'adjust') then raise exception 'Sem permissão para ajustar estas horas.'; end if;
  if entry.updated_at is distinct from p_expected_updated_at then raise exception 'As horas mudaram. Atualize a página antes de ajustar.'; end if;
  if p_reason is null or length(btrim(p_reason)) not between 5 and 500 or p_rate is null or p_rate < 0 or p_rate <> round(p_rate,2) or p_rate::text in ('NaN','Infinity','-Infinity')
    or p_payment_type is null or p_payment_type not in ('hourly','daily') or p_clock_in is null or p_clock_out is null or p_interval is null then raise exception 'Confira os dados e informe o motivo do ajuste.'; end if;
  in_instant := (entry.work_date + p_clock_in::time) at time zone 'Europe/Brussels';
  out_instant := (entry.work_date + p_clock_out::time) at time zone 'Europe/Brussels';
  if (in_instant at time zone 'Europe/Brussels')::time <> p_clock_in::time
    or (out_instant at time zone 'Europe/Brussels')::time <> p_clock_out::time then
    raise exception 'Horário inexistente na Bélgica devido à mudança de horário de verão.';
  end if;
  perform set_config('euroap.work_reason',btrim(p_reason),true);
  update public.time_entries set clock_in_time=p_clock_in,clock_out_time=p_clock_out,interval_minutes=p_interval,
    clock_in_at=in_instant,clock_out_at=out_instant,
    payment_type=p_payment_type,hourly_rate=case when p_payment_type='hourly' then p_rate end,
    daily_rate=case when p_payment_type='daily' then p_rate end,entry_source='manual',closed_automatically=false,updated_at=clock_timestamp()
  where id=p_id;
end;
$$;

create or replace function public.record_work_hour_payment(p_request_id uuid, p_id text, p_expected_updated_at timestamptz, p_expected_amount numeric, p_currency text, p_paid_on date, p_method text, p_reference text)
returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare actor public.profiles%rowtype; entry public.time_entries%rowtype; amount_due numeric; existing public.work_hour_payments%rowtype;
begin
  select * into actor from public.profiles where id=auth.uid();
  if not found then raise exception 'Sessão inválida.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('work-management:' || actor.group_id,0));
  select * into entry from public.time_entries where id=p_id for update;
  if not found or not public.can_access_worker_hours(entry.auth_user_id,entry.group_id,'pay') then raise exception 'Sem permissão para registrar este pagamento.'; end if;
  select * into existing from public.work_hour_payments where request_id=p_request_id;
  if found then
    if existing.work_entry_id=p_id and existing.paid_by=actor.id and existing.amount=p_expected_amount and existing.currency=p_currency
      and existing.paid_on=p_paid_on and existing.method=btrim(p_method) and existing.reference=btrim(p_reference) then return; end if;
    raise exception 'Identificador de pagamento já utilizado.';
  end if;
  if entry.updated_at is distinct from p_expected_updated_at then raise exception 'As horas mudaram. Atualize antes de registrar o pagamento.'; end if;
  if entry.clock_out_time is null or entry.clock_out_time <= entry.clock_in_time then raise exception 'Encerre e confira as horas antes de pagar.'; end if;
  amount_due := round(case when entry.payment_type='daily' then entry.daily_rate
    else (extract(epoch from (entry.clock_out_time::time-entry.clock_in_time::time))/60-entry.interval_minutes)/60*entry.hourly_rate end,2);
  if amount_due is null or amount_due <= 0 or amount_due::text in ('NaN','Infinity','-Infinity') or p_expected_amount is distinct from amount_due
    or p_request_id is null or p_currency is null or p_currency not in ('EUR','BRL','USD') or p_paid_on is null
    or p_paid_on > (now() at time zone 'Europe/Brussels')::date
    or p_method is null or length(btrim(p_method)) not between 1 and 80 or p_reference is null or length(btrim(p_reference)) not between 1 and 200 then
    raise exception 'Confira o valor acordado, a moeda, a data e a referência do pagamento.';
  end if;
  if exists(select 1 from public.work_hour_payments where work_entry_id=p_id) then raise exception 'Estas horas já foram pagas.'; end if;
  insert into public.work_hour_payments(request_id,work_entry_id,worker_id,group_id,paid_by,amount,currency,paid_on,method,reference,entry_snapshot)
  values(p_request_id,p_id,entry.auth_user_id,entry.group_id,actor.id,amount_due,p_currency,p_paid_on,btrim(p_method),btrim(p_reference),to_jsonb(entry));
  insert into public.work_hour_audit(group_id,worker_id,actor_id,work_entry_id,action,after_data)
  values(entry.group_id,entry.auth_user_id,actor.id,p_id,'payment_recorded',jsonb_build_object('request_id',p_request_id,'amount',amount_due,'currency',p_currency,'reference',btrim(p_reference)));
end;
$$;

revoke all on function public.work_management_roster() from public,anon;
revoke all on function public.assign_work_manager(uuid,uuid,boolean,boolean,boolean) from public,anon;
revoke all on function public.set_work_manager_role(uuid,text) from public,anon;
revoke all on function public.adjust_managed_work_entry(text,timestamptz,text,text,integer,text,numeric,text) from public,anon;
revoke all on function public.record_work_hour_payment(uuid,text,timestamptz,numeric,text,date,text,text) from public,anon;
grant execute on function public.work_management_roster() to authenticated;
grant execute on function public.assign_work_manager(uuid,uuid,boolean,boolean,boolean) to authenticated;
grant execute on function public.set_work_manager_role(uuid,text) to authenticated;
grant execute on function public.adjust_managed_work_entry(text,timestamptz,text,text,integer,text,numeric,text) to authenticated;
grant execute on function public.record_work_hour_payment(uuid,text,timestamptz,numeric,text,date,text,text) to authenticated;
notify pgrst,'reload schema';
commit;
