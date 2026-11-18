begin;

do $$
declare
  signature text;
  proc oid;
  bad_grants integer;
begin
  foreach signature in array array[
    'private.admin_assert_actor(uuid)',
    'public.admin_create_app_user(uuid,uuid,text,text,text[])',
    'public.admin_update_user_access(uuid,uuid,text,text[])',
    'public.admin_set_user_active(uuid,uuid,boolean)',
    'public.admin_create_team(uuid,text)',
    'public.admin_update_team(uuid,text,text,integer,boolean)',
    'public.admin_revoke_user_sessions(uuid,uuid)'
  ] loop
    proc := to_regprocedure(signature);
    if proc is null then raise exception 'missing exact RPC: %', signature; end if;
    if (select pg_get_userbyid(proowner) from pg_proc where oid = proc) <> 'postgres' then
      raise exception 'wrong owner: %', signature;
    end if;
    if not (select prosecdef from pg_proc where oid = proc) then
      raise exception 'not security definer: %', signature;
    end if;
    if (select proconfig is null or cardinality(proconfig) <> 1
          or split_part(proconfig[1], '=', 1) <> 'search_path'
          or replace(split_part(proconfig[1], '=', 2), '"', '') <> ''
        from pg_proc where oid = proc) then
      raise exception 'wrong fixed search_path: %', signature;
    end if;
    if not has_function_privilege('service_role', signature, 'EXECUTE')
       or has_function_privilege('anon', signature, 'EXECUTE')
       or has_function_privilege('authenticated', signature, 'EXECUTE') then
      raise exception 'unsafe execute contract: %', signature;
    end if;
    select count(*) into bad_grants
    from aclexplode(coalesce((select proacl from pg_proc where oid = proc), acldefault('f', (select proowner from pg_proc where oid = proc)))) a
    join pg_roles r on r.oid = a.grantee
    where a.privilege_type = 'EXECUTE' and r.rolname not in ('postgres', 'service_role');
    if bad_grants <> 0 then raise exception 'arbitrary execute grantee: %', signature; end if;
    if signature = 'public.admin_revoke_user_sessions(uuid,uuid)' and (
      pg_get_functiondef(proc) not like '%pg_advisory_xact_lock%'
      or pg_get_functiondef(proc) not like '%private.admin_assert_actor(p_actor_id)%'
      or pg_get_functiondef(proc) not like '%arsa.sor%'
    ) then raise exception 'session revoke body safeguards missing'; end if;
  end loop;
end;
$$;

-- Six new CREATE FUNCTION signatures intentionally abort on any pre-existing
-- collision. The known admin_revoke_user_sessions signature is intentionally
-- replaced so its shared-lock and root-session safeguards are upgraded.
-- No JWT/session behavior is fabricated in this rollback-only catalog probe.
rollback;
