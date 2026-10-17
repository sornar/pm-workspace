set local lock_timeout='5s';
select pg_advisory_xact_lock(hashtextextended('pm_workspace:kpi',0));
select pg_advisory_xact_lock(hashtextextended('pm_workspace:1RHNXucbFk42H6n8V-yLqL7NIZqvgzpiOd5lSci8rrg0',0));
lock table public.kpis,public.teams,public.app_users,public.user_team_access in access exclusive mode;
do $cutover$
declare prior jsonb; baseline jsonb; grants jsonb; routines jsonb; routine record;
begin
 if exists(select 1 from pm_workspace.pending_writes) then raise exception 'Unresolved pending writes'; end if;
 select body into prior from pm_workspace.kpi_documents where kind='cutover' and id='latest';
 if prior is not null then raise exception 'Existing cutover requires review'; end if;
 if not exists(select 1 from pm_workspace.kpi_documents where kind='system' and id='writes' and body->>'readOnly'='true') then raise exception 'Expected maintenance gate closed'; end if;
 select jsonb_build_object('count',count(*),'hash',md5(string_agg((to_jsonb(k)-'pm_revision')::text,',' order by id))) into baseline from public.kpis k;
 if baseline->>'count'<>'20' or baseline->>'hash'<>'745af57724401959dcaad5b358fdb4d3' then raise exception 'KPI baseline changed'; end if;
 select coalesce(jsonb_agg(format('grant %s on table %I.%I to %s',privilege_type,table_schema,table_name,case when grantee='PUBLIC' then 'PUBLIC' else quote_ident(grantee) end)),'[]') into grants
 from information_schema.table_privileges where table_schema='public' and table_name in ('kpis','teams','app_users','user_team_access') and grantee in ('PUBLIC','anon','authenticated','service_role');
 select coalesce(jsonb_agg(format('grant execute on function %I.%I(%s) to %s',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid),case when a.grantee=0 then 'PUBLIC' else quote_ident(r.rolname) end)),'[]') into routines
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a left join pg_roles r on r.oid=a.grantee
 where n.nspname='public' and p.proname in ('admin_create_app_user','admin_update_user_access','admin_set_user_active','admin_create_team','admin_update_team','admin_revoke_user_sessions') and (a.grantee=0 or r.rolname in ('anon','authenticated','service_role'));
 insert into pm_workspace.kpi_documents(kind,id,body) values('cutover','latest',jsonb_build_object('before',baseline,'grants',grants||routines,'startedAt',clock_timestamp(),'approval','User explicitly requested activation of normal PM Workspace after disclosure of incomplete interactive pilot','pilotCompleted',false,'deployedAuthVerified',true,'legacyEdgeDisabled',false));
 revoke all on public.kpis,public.teams,public.app_users,public.user_team_access from public,anon,authenticated,service_role;
 for routine in select n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) as args from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('admin_create_app_user','admin_update_user_access','admin_set_user_active','admin_create_team','admin_update_team','admin_revoke_user_sessions')
 loop execute format('revoke all on function %I.%I(%s) from public,anon,authenticated,service_role',routine.nspname,routine.proname,routine.args); end loop;
end $cutover$;
