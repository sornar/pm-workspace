begin;

-- Keep KPI audit timestamps server-owned and immune to client-side tampering.
create or replace function public.set_kpis_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := coalesce(new.created_at, now());
  else
    new.created_at := old.created_at;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

-- Recreate the trigger deterministically for both existing and freshly restored projects.
drop trigger if exists set_kpis_updated_at on public.kpis;
create trigger set_kpis_updated_at
before insert or update on public.kpis
for each row
execute function public.set_kpis_updated_at();

-- The platform event trigger helper is privileged infrastructure, not a public RPC endpoint.
do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    execute 'revoke execute on function public.rls_auto_enable() from public, anon, authenticated';
  end if;
end;
$$;

commit;
