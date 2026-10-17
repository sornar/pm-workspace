begin;

-- This is a trigger helper, not a Data API RPC. Keep invocation internal to PostgreSQL.
do $$
begin
  if to_regprocedure('public.set_kpis_updated_at()') is not null then
    execute 'revoke all on function public.set_kpis_updated_at() from public, anon, authenticated, service_role';
  end if;
end;
$$;

commit;
