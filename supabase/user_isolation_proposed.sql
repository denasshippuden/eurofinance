-- PROPOSTA NAO EXECUTADA
-- Objetivo: endurecer isolamento por usuario mantendo visao de grupo somente para:
-- gastos, contas fixas, entradas, transacoes e falta receber.
--
-- Antes de aplicar:
-- 1. Rodar apenas os SELECTs de auditoria abaixo.
-- 2. Mapear proprietarios reais dos registros antigos.
-- 3. Preencher user_id somente apos identificacao correta.

-- Colunas novas ficam nullable ate a migracao segura de registros antigos.
alter table public.audit_entries add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.employers add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.payments add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.payment_items add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.recurring_expenses add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.recurring_expense_instances add column if not exists user_id uuid references auth.users(id) on delete cascade;

-- Alias padrao solicitado, preservando auth_user_id existente.
alter table public.time_entries add column if not exists user_id uuid references auth.users(id) on delete cascade;
alter table public.receivables add column if not exists user_id uuid references auth.users(id) on delete cascade;

-- Auditoria de registros sem proprietario mapeavel.
select 'audit_entries' as table_name, count(*) as rows_without_user_id from public.audit_entries where user_id is null;
select 'employers' as table_name, count(*) as rows_without_user_id from public.employers where user_id is null;
select 'payments' as table_name, count(*) as rows_without_user_id from public.payments where user_id is null;
select 'payment_items' as table_name, count(*) as rows_without_user_id from public.payment_items where user_id is null;
select 'recurring_expenses' as table_name, count(*) as rows_without_user_id from public.recurring_expenses where user_id is null;
select 'recurring_expense_instances' as table_name, count(*) as rows_without_user_id from public.recurring_expense_instances where user_id is null;
select 'time_entries' as table_name, count(*) as rows_without_user_id from public.time_entries where user_id is null;
select 'receivables' as table_name, count(*) as rows_without_user_id from public.receivables where user_id is null;

create index if not exists audit_entries_user_created_idx on public.audit_entries(user_id, created_at desc);
create index if not exists employers_user_active_name_idx on public.employers(user_id, active, name);
create unique index if not exists employers_user_normalized_name_idx on public.employers(user_id, normalized_name);
create index if not exists payments_user_employer_date_idx on public.payments(user_id, employer_id, received_at desc);
create index if not exists payment_items_user_payment_idx on public.payment_items(user_id, payment_id);
create index if not exists recurring_expenses_user_status_idx on public.recurring_expenses(user_id, status);
create index if not exists recurring_expense_instances_user_month_idx on public.recurring_expense_instances(user_id, recurrence_month);
create index if not exists time_entries_user_date_idx on public.time_entries(user_id, work_date desc);
create index if not exists receivables_user_status_due_idx on public.receivables(user_id, status, due_date);

-- Politicas propostas para tabelas individuais.
-- Aplicar somente depois de preencher user_id dos registros antigos.
drop policy if exists "Employers are visible to group" on public.employers;
create policy "Employers are private"
on public.employers
for all
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "Payments are visible to group" on public.payments;
create policy "Payments are private"
on public.payments
for all
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "Payment items are visible to group" on public.payment_items;
create policy "Payment items are private"
on public.payment_items
for all
using (
  auth.uid() = user_id
  and exists (
    select 1 from public.payments
    where payments.id = payment_items.payment_id
      and payments.user_id = auth.uid()
  )
)
with check (
  auth.uid() = user_id
  and exists (
    select 1 from public.payments
    where payments.id = payment_items.payment_id
      and payments.user_id = auth.uid()
  )
);

-- Falta receber continua com visao por grupo, mas inserts devem ser do usuario autenticado.
drop policy if exists "Receivables can be inserted by group" on public.receivables;
create policy "Receivables can be inserted by group owner"
on public.receivables
for insert
with check (
  auth.uid() = auth_user_id
  and (user_id is null or auth.uid() = user_id)
  and exists (
    select 1 from public.profiles
    where profiles.id = auth.uid()
      and profiles.group_id = receivables.group_id
  )
);

-- Horas ficam sempre individuais.
drop policy if exists "Time entries can be selected by owner or group master" on public.time_entries;
drop policy if exists "Time entries can be inserted by owner or group master" on public.time_entries;
drop policy if exists "Time entries can be updated by owner or group master" on public.time_entries;
drop policy if exists "Time entries can be deleted by owner or group master" on public.time_entries;
drop policy if exists "Time entries are private" on public.time_entries;
create policy "Time entries are private"
on public.time_entries
for all
using (auth.uid() = auth_user_id and (user_id is null or auth.uid() = user_id))
with check (auth.uid() = auth_user_id and (user_id is null or auth.uid() = user_id));

-- Regra de relacionamento: hora nao pode apontar para patrao de outro usuario.
-- Aplicar como trigger depois da migracao de employers.user_id.
