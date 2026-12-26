-- Apply after identity_permissions.sql and the installed finance modules.
-- Historical transactions are preserved; no historical approval is invented.
begin;
set local lock_timeout='10s';
set local statement_timeout='120s';
do $$
declare field text;
begin
  if has_table_privilege('authenticated','public.profiles','INSERT,DELETE,TRUNCATE') then raise exception 'Profile provisioning must be restricted before confirmations are installed.';end if;
  foreach field in array array['id','app_user_id','group_id','role'] loop
    if has_column_privilege('authenticated','public.profiles',field,'UPDATE') then
      raise exception 'Apply and validate identity_permissions.sql before enabling confirmations.';
    end if;
  end loop;
end;
$$;
create unique index if not exists profiles_group_wallet_unique on public.profiles(group_id,app_user_id) where app_user_id is not null;
alter table public.transactions add column if not exists confirmation_revision integer not null default 1 check(confirmation_revision>0);
alter table public.transactions add column if not exists origin_kind text;
alter table public.transactions add column if not exists origin_id text;
alter table public.transactions add column if not exists origin_item_id text;
alter table public.transactions drop constraint if exists transactions_confirmation_origin_check;
alter table public.transactions add constraint transactions_confirmation_origin_check check(
  (origin_kind is null and origin_id is null and origin_item_id is null)
  or (origin_kind is not null and origin_kind in ('receivable_payment','work_payment') and origin_id is not null and origin_item_id is not null)
);
create unique index if not exists transactions_receipt_origin_unique on public.transactions(origin_kind,origin_id,origin_item_id) where origin_kind is not null;

create table if not exists public.finance_confirmations (
  transaction_id uuid not null,
  confirmation_revision integer not null check(confirmation_revision>0),
  group_id text not null,
  wallet_user_id text not null,
  actor_auth_id uuid references auth.users(id) on delete set null,
  actor_app_user_id text not null,
  decision text not null check(decision in ('confirmed','rejected')),
  decided_at timestamptz not null default now(),
  transaction_snapshot jsonb not null,
  primary key(transaction_id,confirmation_revision)
);
alter table public.finance_confirmations enable row level security;
revoke all on public.finance_confirmations from public,anon,authenticated;
grant select on public.finance_confirmations to authenticated;
drop policy if exists "Confirmations follow readable transactions" on public.finance_confirmations;
create policy "Confirmations follow readable transactions" on public.finance_confirmations for select to authenticated using(
  exists(select 1 from public.profiles p where p.id=auth.uid() and p.group_id=finance_confirmations.group_id and (p.role='master' or p.app_user_id=finance_confirmations.wallet_user_id))
  and exists(select 1 from public.transactions t where t.id=finance_confirmations.transaction_id and t.group_id=finance_confirmations.group_id)
);

-- Callable only by trusted receipt triggers and the administrative backfill.
create or replace function public.queue_finance_receipt(p_kind text,p_source text,p_item text,p_owner uuid,p_group text,p_description text,p_amount numeric,p_currency text,p_date date,p_method text)
returns void language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare owner_profile public.profiles%rowtype; actor public.profiles%rowtype;
begin
  select * into owner_profile from public.profiles where id=p_owner and group_id=p_group;
  if not found or owner_profile.app_user_id is null then raise exception 'O destinatário do recebimento precisa de um perfil válido.'; end if;
  if p_amount is null or p_amount<=0 or p_amount::text in ('NaN','Infinity','-Infinity') or p_currency is null or p_currency not in ('EUR','BRL','USD') or p_date is null then raise exception 'Dados do recebimento inválidos.'; end if;
  select * into actor from public.profiles where id=auth.uid() and group_id=p_group;
  insert into public.transactions(user_id,group_id,wallet_user_id,wallet_user_name,type,description,amount,currency,category,payment_method,source,date,created_by_user_id,created_by_name,updated_by_user_id,updated_by_name,origin_kind,origin_id,origin_item_id)
  values(coalesce(actor.id,owner_profile.id),p_group,owner_profile.app_user_id,owner_profile.name,'income',p_description,p_amount,p_currency,
    case when p_kind='work_payment' then 'Salário' else 'Cliente' end,p_method,
    case when p_kind='work_payment' then 'Pagamento de horas' else 'Recebimento de título' end,p_date,
    coalesce(actor.app_user_id,'system'),coalesce(actor.name,'Sistema'),coalesce(actor.app_user_id,'system'),coalesce(actor.name,'Sistema'),p_kind,p_source,p_item)
  on conflict do nothing;
end;
$$;
revoke all on function public.queue_finance_receipt(text,text,text,uuid,text,text,numeric,text,date,text) from public,anon,authenticated;

-- Invoker rights preserve the distinction between ordinary clients and the trusted receipt function.
create or replace function public.guard_finance_confirmation_revision()
returns trigger language plpgsql set search_path=pg_catalog,pg_temp as $$
begin
  if tg_op='DELETE' then
    if old.origin_kind is not null then raise exception 'Recebimentos vinculados devem ser revisados, não excluídos.'; end if;
    return old;
  end if;
  if tg_op='INSERT' then
    if new.origin_kind is not null and current_user::regrole <> (select proowner from pg_catalog.pg_proc where oid='public.queue_finance_receipt(text,text,text,uuid,text,text,numeric,text,date,text)'::regprocedure) then
      raise exception 'A origem de um recebimento não pode ser atribuída pelo cliente.';
    end if;
    new.confirmation_revision:=1;
  else
    if (new.origin_kind,new.origin_id,new.origin_item_id) is distinct from (old.origin_kind,old.origin_id,old.origin_item_id) then raise exception 'A origem do lançamento não pode mudar.'; end if;
    if old.origin_kind is not null and (new.user_id,new.group_id,new.wallet_user_id,new.type,new.amount,new.currency,new.date,new.description,new.category,new.payment_method,new.source,new.notes)
      is distinct from (old.user_id,old.group_id,old.wallet_user_id,old.type,old.amount,old.currency,old.date,old.description,old.category,old.payment_method,old.source,old.notes) then
      raise exception 'Os valores deste recebimento pertencem ao módulo de origem.';
    end if;
    new.confirmation_revision:=old.confirmation_revision+1;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_finance_confirmation_revision() from public,anon,authenticated;
drop trigger if exists guard_finance_confirmation_revision on public.transactions;
create trigger guard_finance_confirmation_revision before insert or update or delete on public.transactions for each row execute function public.guard_finance_confirmation_revision();

create or replace function public.decide_finance_transaction(p_id uuid,p_revision integer,p_decision text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare actor public.profiles%rowtype; item public.transactions%rowtype; saved public.finance_confirmations%rowtype;
begin
  select * into actor from public.profiles where id=auth.uid();
  if not found then raise exception 'Sessão inválida.'; end if;
  select * into item from public.transactions where id=p_id for update;
  if not found or item.group_id<>actor.group_id or item.wallet_user_id is distinct from actor.app_user_id then raise exception 'Somente o dono da carteira pode confirmar este lançamento.'; end if;
  if p_revision is distinct from item.confirmation_revision then raise exception 'O lançamento mudou. Atualize as notificações antes de decidir.'; end if;
  if p_decision is null or p_decision not in ('confirmed','rejected') then raise exception 'Decisão inválida.'; end if;
  if p_decision='confirmed' and (item.amount<=0 or item.amount::text in ('NaN','Infinity','-Infinity') or item.currency not in ('EUR','BRL','USD')) then raise exception 'Confira o valor e a moeda antes de confirmar.';end if;
  select * into saved from public.finance_confirmations where transaction_id=p_id and confirmation_revision=p_revision;
  if found then
    if saved.decision<>p_decision then raise exception 'Este lançamento já foi revisado.'; end if;
  else
    insert into public.finance_confirmations(transaction_id,confirmation_revision,group_id,wallet_user_id,actor_auth_id,actor_app_user_id,decision,transaction_snapshot)
    values(item.id,item.confirmation_revision,item.group_id,item.wallet_user_id,actor.id,actor.app_user_id,p_decision,to_jsonb(item)) returning * into saved;
  end if;
  return to_jsonb(item)||jsonb_build_object('confirmation_status',saved.decision,'confirmation_decided_at',saved.decided_at,'confirmation_decided_by',saved.actor_app_user_id);
end;
$$;
revoke all on function public.decide_finance_transaction(uuid,integer,text) from public,anon;
grant execute on function public.decide_finance_transaction(uuid,integer,text) to authenticated;

create or replace function public.reopen_finance_transaction(p_id uuid,p_revision integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare actor public.profiles%rowtype; item public.transactions%rowtype;
begin
  select * into actor from public.profiles where id=auth.uid();
  if not found then raise exception 'Sessão inválida.';end if;
  select * into item from public.transactions where id=p_id for update;
  if not found or item.group_id<>actor.group_id or item.wallet_user_id is distinct from actor.app_user_id then raise exception 'Somente o dono da carteira pode reabrir este lançamento.';end if;
  if item.confirmation_revision is distinct from p_revision then raise exception 'O lançamento mudou. Atualize as notificações.';end if;
  if exists(select 1 from public.finance_confirmations where transaction_id=p_id and confirmation_revision=p_revision) then
    update public.transactions set updated_by_user_id=actor.app_user_id,updated_by_name=actor.name where id=p_id returning * into item;
  end if;
  return to_jsonb(item);
end;
$$;
revoke all on function public.reopen_finance_transaction(uuid,integer) from public,anon;
grant execute on function public.reopen_finance_transaction(uuid,integer) to authenticated;

create or replace function public.sync_receivable_confirmation(p_payment text,p_receivable text)
returns void language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare receipt record;
begin
  select p.id,p.group_id,p.currency,p.received_at,r.id as title_id,r.work_or_service,r.group_id as title_group,r.currency as title_currency,i.applied_amount,owner_profile.id as owner_id
  into receipt from public.payment_items i join public.payments p on p.id=i.payment_id join public.receivables r on r.id=i.receivable_id
  left join public.profiles owner_profile on owner_profile.app_user_id=r.app_user_id and owner_profile.group_id=r.group_id
  where i.payment_id=p_payment and i.receivable_id=p_receivable;
  if not found then return; end if;
  if receipt.group_id<>receipt.title_group or receipt.currency<>receipt.title_currency then raise exception 'O recebimento não corresponde ao grupo e moeda do título.'; end if;
  perform public.queue_finance_receipt('receivable_payment',receipt.id,receipt.title_id,receipt.owner_id,receipt.group_id,'Recebimento: '||receipt.work_or_service,receipt.applied_amount,receipt.currency,receipt.received_at,null);
end;
$$;
revoke all on function public.sync_receivable_confirmation(text,text) from public,anon,authenticated;
create or replace function public.queue_receivable_confirmation_trigger()
returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin perform public.sync_receivable_confirmation(new.payment_id,new.receivable_id);return null;end;
$$;
revoke all on function public.queue_receivable_confirmation_trigger() from public,anon,authenticated;

create or replace function public.sync_work_payment_confirmation(p_id uuid)
returns void language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare receipt record;
begin
  select * into receipt from public.work_hour_payments where id=p_id;
  if not found then return; end if;
  perform public.queue_finance_receipt('work_payment',receipt.id::text,'',receipt.worker_id,receipt.group_id,'Pagamento de horas',receipt.amount,receipt.currency,receipt.paid_on,receipt.method);
end;
$$;
revoke all on function public.sync_work_payment_confirmation(uuid) from public,anon,authenticated;
create or replace function public.queue_work_confirmation_trigger()
returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin perform public.sync_work_payment_confirmation(new.id);return null;end;
$$;
revoke all on function public.queue_work_confirmation_trigger() from public,anon,authenticated;

create or replace function public.protect_notified_receipt()
returns trigger language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  if tg_table_name='payments' then
    if exists(select 1 from public.transactions where origin_kind='receivable_payment' and origin_id=old.id) then raise exception 'Este pagamento já gerou pedidos de confirmação. Preserve o registro e use um procedimento auditado de correção.'; end if;
  else
    if exists(select 1 from public.transactions where origin_kind='receivable_payment' and origin_id=old.payment_id and origin_item_id=old.receivable_id) then raise exception 'Este recebimento já foi encaminhado para confirmação.'; end if;
  end if;
  if tg_op='DELETE' then return old; end if;return new;
end;
$$;
revoke all on function public.protect_notified_receipt() from public,anon,authenticated;

do $$
declare row record;
begin
  if to_regclass('public.payment_items') is not null and to_regclass('public.payments') is not null and to_regclass('public.receivables') is not null then
    drop trigger if exists queue_receivable_confirmation on public.payment_items;
    create trigger queue_receivable_confirmation after insert on public.payment_items for each row execute function public.queue_receivable_confirmation_trigger();
    drop trigger if exists protect_notified_payment on public.payments;
    create trigger protect_notified_payment before update or delete on public.payments for each row execute function public.protect_notified_receipt();
    drop trigger if exists protect_notified_payment_item on public.payment_items;
    create trigger protect_notified_payment_item before update or delete on public.payment_items for each row execute function public.protect_notified_receipt();
    for row in select i.payment_id,i.receivable_id from public.payment_items i join public.receivables r on r.id=i.receivable_id where exists(select 1 from public.profiles p where p.app_user_id=r.app_user_id and p.group_id=r.group_id) loop
      perform public.sync_receivable_confirmation(row.payment_id,row.receivable_id);
    end loop;
  end if;
  if to_regclass('public.work_hour_payments') is not null then
    drop trigger if exists queue_work_confirmation on public.work_hour_payments;
    create trigger queue_work_confirmation after insert on public.work_hour_payments for each row execute function public.queue_work_confirmation_trigger();
    for row in select id from public.work_hour_payments loop perform public.sync_work_payment_confirmation(row.id);end loop;
  end if;
end;
$$;
notify pgrst,'reload schema';
commit;
