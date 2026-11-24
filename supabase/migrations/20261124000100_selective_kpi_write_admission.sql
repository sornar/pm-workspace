begin;
set local lock_timeout = '5s';

-- A new installation starts closed. Only the existing owner can edit system documents.
insert into pm_workspace.kpi_documents(kind, id, body)
values ('system', 'kpi-writes', '{"readOnly":true}');

-- A writer retains a shared row lock until its transaction ends. Closing the
-- gate waits for admitted effects; subsequent writers see the committed hold.
-- No runtime role needs UPDATE permission on the system document.
create function pm_workspace.check_kpi_write_admission() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  gate jsonb;
begin
  if tg_level = 'ROW' then
    -- Only kpi_documents has row triggers. Allow owner maintenance of system
    -- documents while still guarding either end of a business-row key change.
    if tg_op = 'INSERT' and new.kind = 'system' then return new; end if;
    if tg_op = 'DELETE' and old.kind = 'system' then return old; end if;
    if tg_op = 'UPDATE' and old.kind = 'system' and new.kind = 'system' then return new; end if;
  end if;

  select body into gate from pm_workspace.kpi_documents
    where kind = 'system' and id = 'kpi-writes' for share;
  if (gate->'readOnly') is distinct from 'false'::jsonb then
    raise exception using errcode = '55000', message = 'KPI write admission is closed';
  end if;
  if tg_level = 'STATEMENT' then return null; end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function pm_workspace.check_kpi_write_admission() from public;

create trigger kpi_document_write_admission before insert or update or delete
  on pm_workspace.kpi_documents for each row execute function pm_workspace.check_kpi_write_admission();
create trigger kpi_document_truncate_admission before truncate
  on pm_workspace.kpi_documents for each statement execute function pm_workspace.check_kpi_write_admission();

do $$
declare
  relation regclass;
begin
  foreach relation in array array[
    'public.kpis'::regclass, 'pm_workspace.kpi_audit'::regclass,
    'pm_workspace.kpi_receipts'::regclass, 'pm_workspace.kpi_period_cycles'::regclass,
    'pm_workspace.kpi_period_measurements'::regclass, 'pm_workspace.kpi_period_publications'::regclass,
    'pm_workspace.kpi_period_audit'::regclass, 'pm_workspace.kpi_period_receipts'::regclass
  ] loop
    execute format('create trigger kpi_write_admission before insert or update or delete or truncate on %s
      for each statement execute function pm_workspace.check_kpi_write_admission()', relation);
  end loop;
end;
$$;
commit;
