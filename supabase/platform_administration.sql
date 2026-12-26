-- Apply AFTER identity_permissions.sql and work_management.sql.
-- member=User, master=ADM, manager=Gestor. Existing IDs and hours are preserved.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '60s';

do $$
begin
  if has_table_privilege('authenticated','public.profiles','INSERT,DELETE,TRUNCATE')
     or has_column_privilege('authenticated','public.profiles','role','UPDATE')
     or has_column_privilege('authenticated','public.profiles','group_id','UPDATE') then
    raise exception 'Apply identity_permissions.sql before platform administration.';
  end if;
  if to_regclass('public.work_hour_audit') is null then raise exception 'Apply work_management.sql first.'; end if;
end;
$$;

create table if not exists public.platform_user_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null references public.profiles(id),
  target_id uuid not null references public.profiles(id),
  action text not null check (action in ('role_changed','assignment_saved','assignment_removed')),
  reason text not null check (length(btrim(reason)) between 5 and 500),
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz not null default now()
);
create index if not exists platform_user_audit_created_idx on public.platform_user_audit(created_at desc, id);
alter table public.platform_user_audit enable row level security;
revoke all on public.platform_user_audit from public, anon, authenticated;

create or replace function public.is_platform_admin()
returns boolean language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select exists (select 1 from public.profiles where id=auth.uid() and role='master');
$$;
revoke all on function public.is_platform_admin() from public,anon;
grant execute on function public.is_platform_admin() to authenticated;

create or replace function public.can_access_worker_hours(p_worker uuid, p_group text, p_permission text default 'view')
returns boolean language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select p_permission in ('view','adjust','pay') and exists (
    select 1 from public.profiles actor
    join public.profiles worker on worker.id=p_worker and worker.group_id=p_group
    where actor.id=auth.uid() and (
      actor.role='master' and (p_permission='view' or actor.id<>worker.id)
      or p_permission='view' and actor.id=worker.id
      or actor.role='manager' and actor.id<>worker.id and worker.role<>'master'
        and actor.group_id=worker.group_id and exists (
          select 1 from public.work_manager_assignments a
          where a.manager_id=actor.id and a.worker_id=worker.id and a.group_id=p_group
            and (p_permission='view' or p_permission='adjust' and a.can_adjust or p_permission='pay' and a.can_pay)
        )
    )
  );
$$;

drop policy if exists "Work assignments visible to involved users" on public.work_manager_assignments;
create policy "Work assignments visible to involved users" on public.work_manager_assignments for select to authenticated
using (public.is_platform_admin() or auth.uid()=manager_id or auth.uid()=worker_id);
drop policy if exists "Work assignments boundary" on public.work_manager_assignments;
create policy "Work assignments boundary" on public.work_manager_assignments as restrictive for select to authenticated
using (public.is_platform_admin() or auth.uid()=manager_id or auth.uid()=worker_id);
drop policy if exists "Work payments boundary" on public.work_hour_payments;
create policy "Work payments boundary" on public.work_hour_payments as restrictive for select to authenticated
using (public.can_access_worker_hours(worker_id,group_id));
drop policy if exists "Work audit boundary" on public.work_hour_audit;
create policy "Work audit boundary" on public.work_hour_audit as restrictive for select to authenticated
using (public.can_access_worker_hours(worker_id,group_id));

create or replace function public.work_management_roster()
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare actor public.profiles%rowtype;
begin
  select * into actor from public.profiles where id=auth.uid();
  if not found or actor.role not in ('master','manager') then raise exception 'Acesso restrito ao ADM e Gestor.'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'appUserId',p.app_user_id,'name',p.name,'role',p.role,'groupId',p.group_id) order by p.id)
    from public.profiles p where actor.role='master' or p.id=actor.id or public.can_access_worker_hours(p.id,p.group_id)), '[]'::jsonb);
end;
$$;

create or replace function public.admin_list_users(p_after uuid default null, p_limit integer default 200)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  if not public.is_platform_admin() then raise exception 'Acesso exclusivo do ADM.'; end if;
  if p_limit is null or p_limit not between 1 and 200 then raise exception 'Limite inválido.'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'appUserId',p.app_user_id,'email',p.email,'name',p.name,'role',p.role,'groupId',p.group_id,'groupName',p.group_name,'createdAt',p.created_at) order by p.id)
    from (select * from public.profiles where p_after is null or id>p_after order by id limit p_limit) p), '[]'::jsonb);
end;
$$;

create or replace function public.admin_user_audit(p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  if not public.is_platform_admin() then raise exception 'Acesso exclusivo do ADM.'; end if;
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'Limite inválido.'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'actorId',a.actor_id,'actorName',actor.name,'targetId',a.target_id,'targetName',target.name,'action',a.action,'reason',a.reason,'beforeData',a.before_data,'afterData',a.after_data,'createdAt',a.created_at) order by a.created_at desc,a.id)
    from (select * from public.platform_user_audit order by created_at desc,id limit p_limit) a
    join public.profiles actor on actor.id=a.actor_id join public.profiles target on target.id=a.target_id), '[]'::jsonb);
end;
$$;

create or replace function public.admin_set_user_role(p_user uuid, p_role text, p_reason text)
returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare actor public.profiles%rowtype; target public.profiles%rowtype; removed jsonb;
begin
  -- Shared with assignment writes: role changes and grants cannot race.
  perform pg_advisory_xact_lock(hashtextextended('euroap:platform-authorization',0));
  select * into actor from public.profiles where id=auth.uid();
  if not found or actor.role<>'master' then raise exception 'Acesso exclusivo do ADM.'; end if;
  if p_role is null or p_role not in ('member','manager','master') or p_reason is null or length(btrim(p_reason)) not between 5 and 500 then raise exception 'Confira cargo e motivo.'; end if;
  if p_user=actor.id then raise exception 'O ADM não pode alterar o próprio cargo.'; end if;
  select * into target from public.profiles where id=p_user for update;
  if not found then raise exception 'Usuário não encontrado.'; end if;
  if target.role=p_role then return; end if;
  -- IDs, group, time entries, payments and historical logs never change here.
  select coalesce(jsonb_agg(to_jsonb(a)),'[]'::jsonb) into removed from public.work_manager_assignments a
    where (a.manager_id=p_user and p_role<>'manager') or (a.worker_id=p_user and p_role='master');
  delete from public.work_manager_assignments
    where (manager_id=p_user and p_role<>'manager') or (worker_id=p_user and p_role='master');
  update public.profiles set role=p_role where id=p_user;
  insert into public.platform_user_audit(actor_id,target_id,action,reason,before_data,after_data)
    values(actor.id,p_user,'role_changed',btrim(p_reason),jsonb_build_object('role',target.role,'revokedAssignments',removed),jsonb_build_object('role',p_role));
  insert into public.work_hour_audit(group_id,worker_id,actor_id,action,reason,before_data,after_data)
    values(target.group_id,p_user,actor.id,'role_changed',btrim(p_reason),jsonb_build_object('role',target.role),jsonb_build_object('role',p_role));
end;
$$;

create or replace function public.assign_work_manager(p_manager uuid, p_worker uuid, p_can_adjust boolean, p_can_pay boolean, p_remove boolean default false)
returns void language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare actor public.profiles%rowtype; manager public.profiles%rowtype; worker public.profiles%rowtype; previous jsonb; next_data jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('euroap:platform-authorization',0));
  select * into actor from public.profiles where id=auth.uid();
  if not found or actor.role<>'master' then raise exception 'Somente o ADM define os vínculos.'; end if;
  select * into manager from public.profiles where id=p_manager;
  select * into worker from public.profiles where id=p_worker;
  if manager.id is null or worker.id is null or manager.group_id<>worker.group_id or manager.id=worker.id
    or p_remove is null or p_can_adjust is null or p_can_pay is null
    or (not p_remove and (manager.role<>'manager' or worker.role='master')) then raise exception 'Vínculo inválido. Confira os IDs, os cargos e o grupo.'; end if;
  select to_jsonb(a) into previous from public.work_manager_assignments a where manager_id=p_manager and worker_id=p_worker;
  if p_remove then
    if previous is null then return; end if;
    delete from public.work_manager_assignments where manager_id=p_manager and worker_id=p_worker;
  else
    insert into public.work_manager_assignments(manager_id,worker_id,group_id,can_adjust,can_pay,assigned_by)
      values(p_manager,p_worker,worker.group_id,p_can_adjust,p_can_pay,actor.id)
      on conflict(manager_id,worker_id) do update set can_adjust=excluded.can_adjust,can_pay=excluded.can_pay,assigned_by=excluded.assigned_by,updated_at=now();
    select to_jsonb(a) into next_data from public.work_manager_assignments a where manager_id=p_manager and worker_id=p_worker;
  end if;
  insert into public.platform_user_audit(actor_id,target_id,action,reason,before_data,after_data)
    values(actor.id,p_worker,case when p_remove then 'assignment_removed' else 'assignment_saved' end,
      case when p_remove then 'Vínculo revogado pelo ADM' else 'Vínculo e permissões definidos pelo ADM' end,previous,next_data);
  insert into public.work_hour_audit(group_id,worker_id,actor_id,action,before_data,after_data)
    values(worker.group_id,p_worker,actor.id,case when p_remove then 'assignment_removed' else 'assignment_saved' end,previous,next_data);
end;
$$;

-- Retire the earlier role-changing path: every change now requires an audit reason.
revoke all on function public.set_work_manager_role(uuid,text) from public,anon,authenticated;
revoke all on function public.admin_list_users(uuid,integer) from public,anon;
revoke all on function public.admin_user_audit(integer) from public,anon;
revoke all on function public.admin_set_user_role(uuid,text,text) from public,anon;
grant execute on function public.admin_list_users(uuid,integer) to authenticated;
grant execute on function public.admin_user_audit(integer) to authenticated;
grant execute on function public.admin_set_user_role(uuid,text,text) to authenticated;

-- Personal financial rows do not become team data when somebody becomes a Gestor.
create or replace function public.can_access_personal_wallet(p_group text, p_wallet text)
returns boolean language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select exists (select 1 from public.profiles p where p.id=auth.uid()
    and (p.role='master' or p.group_id=p_group and p.app_user_id=p_wallet));
$$;
revoke all on function public.can_access_personal_wallet(text,text) from public,anon;
grant execute on function public.can_access_personal_wallet(text,text) to authenticated;
drop policy if exists "Personal wallet boundary" on public.transactions;
create policy "Personal wallet boundary" on public.transactions as restrictive for all to authenticated
using (public.can_access_personal_wallet(group_id,wallet_user_id))
with check (public.can_access_personal_wallet(group_id,wallet_user_id));
drop policy if exists "Platform admin transactions" on public.transactions;
create policy "Platform admin transactions" on public.transactions for all to authenticated
using (public.is_platform_admin()) with check (public.is_platform_admin());
drop policy if exists "Personal receivables boundary" on public.receivables;
create policy "Personal receivables boundary" on public.receivables as restrictive for all to authenticated
using (public.is_platform_admin() or auth_user_id=auth.uid() and public.can_access_personal_wallet(group_id,app_user_id))
with check (public.is_platform_admin() or auth_user_id=auth.uid() and public.can_access_personal_wallet(group_id,app_user_id));
drop policy if exists "Platform admin receivables" on public.receivables;
create policy "Platform admin receivables" on public.receivables for all to authenticated
using (public.is_platform_admin()) with check (public.is_platform_admin());
do $$
begin
  if to_regclass('public.recurring_expenses') is not null then
    execute 'drop policy if exists "Personal recurring boundary" on public.recurring_expenses';
    execute 'create policy "Personal recurring boundary" on public.recurring_expenses as restrictive for all to authenticated using (public.can_access_personal_wallet(group_id,wallet_user_id)) with check (public.can_access_personal_wallet(group_id,wallet_user_id))';
  end if;
end;
$$;
notify pgrst,'reload schema';
commit;
