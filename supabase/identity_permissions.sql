-- Block A. Run as the administrative migration role after reviewing docs/identity-permissions.md.
begin;

-- Only Auth Admin may set app_metadata.financeos. An account without an
-- assignment can authenticate with Auth but receives no FinanceOS profile.
create or replace function public.create_profile_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  assignment jsonb := new.raw_app_meta_data->'financeos';
  assigned_group text := nullif(btrim(assignment->>'group_id'), '');
  assigned_role text := assignment->>'role';
  assigned_id text := nullif(btrim(assignment->>'app_user_id'), '');
  assigned_group_name text;
  normalized_email text := lower(coalesce(new.email, ''));
begin
  if assignment is null then
    return new;
  end if;

  select g.name into assigned_group_name
  from public.finance_groups g where g.id = assigned_group;
  if jsonb_typeof(assignment) is distinct from 'object'
     or jsonb_typeof(assignment->'app_user_id') is distinct from 'string'
     or jsonb_typeof(assignment->'group_id') is distinct from 'string'
     or jsonb_typeof(assignment->'role') is distinct from 'string'
     or assigned_id is null or assigned_group_name is null
     or assigned_role is null or assigned_role not in ('member', 'master', 'manager')
     or normalized_email = '' then
    raise exception 'Invalid administrative FinanceOS account assignment';
  end if;

  insert into public.profiles (id, app_user_id, email, name, group_id, group_name, role)
  values (new.id, assigned_id, normalized_email, split_part(normalized_email, '@', 1),
          assigned_group, assigned_group_name, assigned_role);

  insert into public.categories (user_id, group_id, name, type)
  select new.id, assigned_group, seed.name, seed.kind
  from (values
    ('Operacional', 'expense'), ('Software', 'expense'), ('Marketing', 'expense'),
    ('Impostos', 'expense'), ('Transporte', 'expense'), ('Alimentação', 'expense'),
    ('Casa', 'expense'), ('Saúde', 'expense'), ('Educação', 'expense'),
    ('Outros', 'expense'), ('Cliente', 'income'), ('Serviços', 'income'),
    ('Projeto', 'income'), ('Salário', 'income'), ('Reembolso', 'income'),
    ('Outro', 'income')
  ) as seed(name, kind)
  on conflict (group_id, name, type) do nothing;

  return new;
end;
$$;

revoke execute on function public.create_profile_for_new_user() from public, anon, authenticated;
-- Preserve the existing trigger when its binding and event match.
do $$
declare
  signup_trigger record;
  provisioner oid := 'public.create_profile_for_new_user()'::regprocedure;
begin
  select t.tgfoid, t.tgtype, t.tgenabled, t.tgnargs, t.tgqual
    into signup_trigger
  from pg_catalog.pg_trigger t
  where t.tgrelid = 'auth.users'::regclass
    and t.tgname = 'create_profile_on_signup';

  if found then
    -- 5 is AFTER INSERT FOR EACH ROW in pg_trigger.tgtype.
    if signup_trigger.tgfoid <> provisioner or signup_trigger.tgtype <> 5
       or signup_trigger.tgenabled not in ('O', 'A')
       or signup_trigger.tgnargs <> 0 or signup_trigger.tgqual is not null then
      raise exception 'Unexpected auth.users trigger create_profile_on_signup. Review before migrating.';
    end if;
  else
    create trigger create_profile_on_signup
    after insert on auth.users
    for each row execute function public.create_profile_for_new_user();
  end if;

  if exists (
    select 1 from pg_catalog.pg_trigger t
    where t.tgfoid = provisioner and not t.tgisinternal
      and (t.tgrelid <> 'auth.users'::regclass or t.tgname <> 'create_profile_on_signup')
  ) then
    raise exception 'Unexpected additional binding to the FinanceOS provisioning function.';
  end if;
end;
$$;

alter table public.profiles enable row level security;
drop policy if exists "Profiles are private" on public.profiles;
drop policy if exists "Profile owner can read" on public.profiles;
drop policy if exists "Profile owner can update preferences" on public.profiles;
drop policy if exists "Profile owner boundary" on public.profiles;
create policy "Profile owner can read"
on public.profiles for select to authenticated using (id = auth.uid());
create policy "Profile owner can update preferences"
on public.profiles for update to authenticated
using (id = auth.uid()) with check (id = auth.uid());
-- Also constrain any pre-existing permissive policies applicable to authenticated.
create policy "Profile owner boundary"
on public.profiles as restrictive for all to authenticated
using (id = auth.uid()) with check (id = auth.uid());

do $$
declare
  relation record;
  -- Explicit application inventory; optional modules may be absent.
  application_tables constant text[] := array[
    'finance_groups', 'profiles', 'categories', 'transactions', 'audit_entries',
    'time_entries', 'receivables', 'employers', 'payments', 'payment_items',
    'recurring_expenses', 'recurring_expense_instances', 'refunds',
    'work_manager_assignments', 'work_hour_audit', 'work_hour_payments',
    'security_events', 'security_rate_limits', 'finance_confirmations', 'platform_user_audit'
  ];
  candidate record;
  unsafe_default record;
  provisioner oid := 'public.create_profile_for_new_user()'::regprocedure;
  provisioner_owner oid;
begin
  -- CREATE OR REPLACE preserves the existing function owner.
  select p.proowner into strict provisioner_owner
  from pg_catalog.pg_proc p where p.oid = provisioner;

  -- Table-level REVOKE does not remove independently granted column privileges.
  for relation in
    select c.oid, c.relname, string_agg(quote_ident(a.attname), ', ' order by a.attnum) as cols
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    where n.nspname = 'public' and c.relname = any(application_tables) and c.relkind in ('r', 'p', 'v', 'm', 'f')
    group by c.oid, c.relname
  loop
    execute format('revoke truncate, maintain on public.%I from public, anon, authenticated', relation.relname);
    execute format('revoke insert, update, delete, references, trigger on public.%I from public, anon', relation.relname);
    execute format('revoke insert (%1$s), update (%1$s), references (%1$s) on public.%2$I from public, anon',
                   relation.cols, relation.relname);
    if relation.relname = 'profiles' then
      revoke insert, update, delete, references, trigger on public.profiles from authenticated;
      revoke select on public.profiles from public, anon;
      grant select on public.profiles to authenticated;
      execute format('revoke select (%s) on public.profiles from public, anon', relation.cols);
      execute format('revoke insert (%1$s), update (%1$s), references (%1$s) on public.profiles from authenticated',
                     relation.cols);
    end if;
  end loop;

  -- Scope is this creator's future tables throughout public, not a table-name filter.
  -- Confirm postgres does not need these client defaults for unrelated applications.
  -- Only the application migration creator is administered here.
  -- Never ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin (internal service role).
  alter default privileges for role postgres in schema public
    revoke truncate, maintain on tables from public, anon, authenticated;
  alter default privileges for role postgres in schema public
    revoke insert, update, delete, references, trigger on tables from public, anon;

  grant update (name, default_currency, theme) on public.profiles to authenticated;

  if not pg_catalog.has_schema_privilege(provisioner_owner, 'public', 'USAGE')
     or not pg_catalog.has_table_privilege(provisioner_owner, 'public.finance_groups', 'SELECT')
     or not pg_catalog.has_table_privilege(provisioner_owner, 'public.profiles', 'INSERT')
     or not pg_catalog.has_table_privilege(provisioner_owner, 'public.categories', 'INSERT') then
    raise exception 'FinanceOS provisioning function owner lacks required privileges. Review ownership and RLS.';
  end if;

  -- Fail the transaction if a reachable role still supplies unsafe access.
  -- MEMBER deliberately checks a superset of roles usable through SET ROLE.
  for candidate in
    select client.rolname as client_name, reachable.oid, reachable.rolname,
           reachable.rolsuper, reachable.rolbypassrls
    from pg_catalog.pg_roles client
    cross join pg_catalog.pg_roles reachable
    where client.rolname in ('anon', 'authenticated')
      and pg_catalog.pg_has_role(client.oid, reachable.oid, 'MEMBER')
  loop
    if pg_catalog.pg_has_role(candidate.oid, provisioner_owner, 'MEMBER')
       or pg_catalog.has_function_privilege(candidate.oid, provisioner, 'EXECUTE')
       or pg_catalog.has_column_privilege(candidate.oid, 'auth.users', 'raw_app_meta_data', 'INSERT,UPDATE')
       or pg_catalog.has_table_privilege(candidate.oid, 'auth.users', 'TRIGGER')
       or candidate.rolsuper or candidate.rolbypassrls
       or candidate.rolname = 'pg_maintain'
       or pg_catalog.pg_has_role(candidate.oid, (
         select relowner from pg_catalog.pg_class where oid = 'public.profiles'::regclass
       ), 'USAGE')
       or (candidate.client_name = 'anon'
           and pg_catalog.has_any_column_privilege(candidate.oid, 'public.profiles', 'SELECT,UPDATE'))
       or pg_catalog.has_any_column_privilege(candidate.oid, 'public.profiles', 'INSERT,REFERENCES')
       or pg_catalog.has_table_privilege(candidate.oid, 'public.profiles', 'DELETE,TRIGGER')
       or exists (
         select 1 from pg_catalog.pg_attribute a
         where a.attrelid = 'public.profiles'::regclass and a.attnum > 0 and not a.attisdropped
           and a.attname not in ('name', 'default_currency', 'theme')
           and pg_catalog.has_column_privilege(candidate.oid, a.attrelid, a.attnum, 'UPDATE')
       )
       or exists (
         select 1 from pg_catalog.pg_class c
         where c.relnamespace = 'public'::regnamespace
           and c.relname = any(application_tables) and c.relkind in ('r', 'p', 'v', 'm', 'f')
           and (
             pg_catalog.has_table_privilege(candidate.oid, c.oid, 'TRUNCATE,MAINTAIN')
             or (candidate.client_name = 'anon' and (
               pg_catalog.has_table_privilege(candidate.oid, c.oid, 'DELETE,TRIGGER,REFERENCES')
               or pg_catalog.has_any_column_privilege(candidate.oid, c.oid, 'INSERT,UPDATE,REFERENCES')
             ))
           )
       ) then
      raise exception 'Unsafe effective privileges on FinanceOS objects for % via %. Review ownership, ACLs and memberships (including pg_maintain).',
        candidate.client_name, candidate.rolname;
    end if;

    select owner_role.rolname as creator, d.defaclnamespace = 0 as is_global,
           acl.privilege_type into unsafe_default
    from pg_catalog.pg_default_acl d
    join pg_catalog.pg_roles owner_role on owner_role.oid = d.defaclrole
    cross join lateral pg_catalog.aclexplode(d.defaclacl) acl
    where owner_role.rolname <> 'supabase_admin'
      and d.defaclobjtype = 'r'
      and (d.defaclnamespace = 'public'::regnamespace or
           (d.defaclnamespace = 0 and
            pg_catalog.has_schema_privilege(d.defaclrole, 'public', 'CREATE')))
      and (acl.privilege_type in ('TRUNCATE', 'MAINTAIN')
        or (candidate.client_name = 'anon' and acl.privilege_type in
            ('INSERT', 'UPDATE', 'DELETE', 'REFERENCES', 'TRIGGER')))
      and case when acl.grantee = 0 then true
               else pg_catalog.pg_has_role(candidate.oid, acl.grantee, 'USAGE')
          end
    order by d.defaclnamespace, owner_role.rolname, acl.privilege_type
    limit 1;

    if found then
      raise exception 'Unsafe % table default % for creator %, effective for % via %.',
        case when unsafe_default.is_global then 'global' else 'public-schema' end,
        unsafe_default.privilege_type, unsafe_default.creator, candidate.client_name, candidate.rolname
        using hint = 'Review creator privileges, default ACLs and memberships before retrying.';
    end if;
  end loop;
  -- Internal defaults are reported, not changed or silently treated as safe.
  -- This exception NEVER exempts effective grants on existing FinanceOS objects.
  for unsafe_default in
    select d.defaclnamespace, acl.grantee, acl.privilege_type
    from pg_catalog.pg_default_acl d
    cross join lateral pg_catalog.aclexplode(d.defaclacl) acl
    where d.defaclrole = 'supabase_admin'::regrole and d.defaclobjtype = 'r'
      and d.defaclnamespace in (0, 'public'::regnamespace)
      and (acl.privilege_type in ('TRUNCATE', 'MAINTAIN')
        or acl.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'REFERENCES', 'TRIGGER'))
      and case when acl.grantee = 0 then true else exists (
        select 1 from pg_catalog.pg_roles client
        cross join pg_catalog.pg_roles reachable
        where client.rolname in ('anon', 'authenticated')
          and pg_catalog.pg_has_role(client.oid, reachable.oid, 'MEMBER')
          and pg_catalog.pg_has_role(reachable.oid, acl.grantee, 'USAGE')
          and (client.rolname = 'anon' or acl.privilege_type in ('TRUNCATE', 'MAINTAIN'))
      ) end
  loop
    raise warning 'INTERNAL DEFAULT EXCEPTION: creator=supabase_admin schema=% grantee=% privilege=%. Not modified; do not create FinanceOS objects as this role. Audit future object ACLs.',
      case when unsafe_default.defaclnamespace = 0 then 'GLOBAL' else 'public' end,
      case when unsafe_default.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(unsafe_default.grantee) end,
      unsafe_default.privilege_type;
  end loop;

  if not pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'name', 'UPDATE')
     or not pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'default_currency', 'UPDATE')
     or not pg_catalog.has_column_privilege('authenticated', 'public.profiles', 'theme', 'UPDATE') then
    raise exception 'Authenticated users must retain write access to all profile preferences.';
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
