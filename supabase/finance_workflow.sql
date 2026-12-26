-- Apply after receivables.sql and employers_payments.sql.
-- No existing balances or due dates are rewritten.
begin;

alter table public.payments add column if not exists user_id uuid references auth.users(id);
alter table public.payment_items add column if not exists user_id uuid references auth.users(id);

create or replace function public.record_receivable_payment(p_payment jsonb, p_items jsonb)
returns void
language plpgsql security invoker set search_path = public
as $$
declare
  entry jsonb;
  title public.receivables%rowtype;
  applied numeric;
  total numeric := 0;
  expected numeric;
  payment_amount numeric := (p_payment->>'amount')::numeric;
begin
  if auth.uid() is null or not exists (
    select 1 from public.profiles where id = auth.uid() and group_id = p_payment->>'group_id'
  ) then raise exception 'Grupo não autorizado.'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0
    or payment_amount is null or payment_amount <= 0 or payment_amount <> round(payment_amount, 2)
    or nullif(p_payment->>'received_at', '') is null
    or (p_payment->>'currency') not in ('EUR', 'BRL', 'USD') then
    raise exception 'Confira os títulos, a moeda, a data e o valor.';
  end if;
  if (select count(*) from jsonb_array_elements(p_items)) <> (select count(distinct value->>'receivable_id') from jsonb_array_elements(p_items)) then
    raise exception 'Título repetido no recebimento.';
  end if;
  -- Lock in stable order. RLS remains active for all reads and writes.
  for entry in select value from jsonb_array_elements(p_items) order by value->>'receivable_id' loop
    select * into title from public.receivables where id = entry->>'receivable_id' for update;
    if not found then raise exception 'Título indisponível. Atualize a página.'; end if;
    applied := (entry->>'applied_amount')::numeric;
    expected := (entry->>'expected_received_amount')::numeric;
    if title.group_id <> p_payment->>'group_id' or title.currency <> p_payment->>'currency'
      or title.employer_id is distinct from (p_payment->>'employer_id')
      or title.status <> 'open' or expected is null
      or (entry->>'expected_amount')::numeric is distinct from title.amount
      or coalesce(title.received_amount, 0) <> expected
      or applied is null or applied <= 0 or applied <> round(applied, 2)
      or applied > title.amount - coalesce(title.received_amount, 0) then
      raise exception 'O saldo ou os dados do título mudaram. Atualize a página antes de receber.';
    end if;
    total := total + applied;
  end loop;
  if total <> payment_amount then raise exception 'O valor deve corresponder à soma das baixas.'; end if;

  insert into public.payments(id, user_id, group_id, employer_id, amount, currency, received_at, notes)
  values (p_payment->>'id', auth.uid(), p_payment->>'group_id', p_payment->>'employer_id', total, p_payment->>'currency', (p_payment->>'received_at')::date, nullif(p_payment->>'notes', ''));

  for entry in select value from jsonb_array_elements(p_items) loop
    applied := (entry->>'applied_amount')::numeric;
    insert into public.payment_items(payment_id, receivable_id, applied_amount, user_id)
    values(p_payment->>'id', entry->>'receivable_id', applied, auth.uid());
    update public.receivables set
      received_amount = coalesce(received_amount, 0) + applied,
      status = case when coalesce(received_amount, 0) + applied >= amount then 'received' else 'open' end,
      received_at = (p_payment->>'received_at')::date,
      payment_id = p_payment->>'id', updated_at = now()
    where id = entry->>'receivable_id';
    if not found then raise exception 'Sem permissão para baixar o título.'; end if;
  end loop;
end;
$$;
revoke all on function public.record_receivable_payment(jsonb, jsonb) from public, anon;
grant execute on function public.record_receivable_payment(jsonb, jsonb) to authenticated;

create table if not exists public.refunds (
  id text primary key,
  group_id text not null,
  created_by_user_id text not null,
  created_by_name text not null,
  owner_name text not null,
  description text not null,
  amount numeric(14,2) check (amount is null or amount > 0),
  currency text not null check (currency in ('EUR', 'BRL', 'USD')),
  due_date date,
  received_at date,
  status text not null default 'pending' check (status in ('pending', 'sent', 'resolved')),
  photos jsonb not null default '[]',
  history jsonb not null default '[]',
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists refunds_group_status_idx on public.refunds(group_id, status, updated_at desc);
alter table public.refunds enable row level security;
-- Do not depend on the project's implicit default grants for this new table.
revoke all on public.refunds from public, anon, authenticated;
grant select, insert, update, delete on public.refunds to authenticated;
drop policy if exists "Refunds belong to group" on public.refunds;
create policy "Refunds belong to group" on public.refunds for all to authenticated
using (exists(select 1 from public.profiles where id = auth.uid() and group_id = refunds.group_id))
with check (exists(select 1 from public.profiles where id = auth.uid() and group_id = refunds.group_id));

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values('refund-photos', 'refund-photos', false, 2097152, array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
on conflict(id) do nothing;
drop policy if exists "Refund photos belong to group" on storage.objects;
create policy "Refund photos belong to group" on storage.objects for all to authenticated
using (bucket_id = 'refund-photos' and exists(select 1 from public.profiles where id = auth.uid() and group_id = (storage.foldername(name))[1]))
with check (bucket_id = 'refund-photos' and exists(select 1 from public.profiles where id = auth.uid() and group_id = (storage.foldername(name))[1]));

commit;
notify pgrst, 'reload schema';
