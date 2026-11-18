-- Apply after the private PM control-store migration. Existing KPI rows are untouched.
create role pm_kpi_server nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
alter table public.kpis add column pm_revision bigint not null default 1;
create function pm_workspace.bump_kpi_revision() returns trigger language plpgsql set search_path='' as $$
begin new.pm_revision := old.pm_revision + 1; return new; end $$;
revoke all on function pm_workspace.bump_kpi_revision() from public,anon,authenticated;
create trigger pm_kpi_revision before update on public.kpis for each row execute function pm_workspace.bump_kpi_revision();
grant usage on schema pm_workspace,public to pm_kpi_server;
create table pm_workspace.kpi_documents(kind text not null,id text not null,body jsonb not null,primary key(kind,id));
create table pm_workspace.kpi_receipts(id text primary key,body jsonb not null,created_at timestamptz not null default now());
create table pm_workspace.kpi_audit(id uuid primary key,body jsonb not null,created_at timestamptz not null default now());
create index kpi_audit_time on pm_workspace.kpi_audit(created_at desc,id desc);
create index kpi_audit_import on pm_workspace.kpi_audit((body->>'importId'),created_at desc);
alter table pm_workspace.kpi_documents enable row level security;
alter table pm_workspace.kpi_receipts enable row level security;
alter table pm_workspace.kpi_audit enable row level security;
revoke all on pm_workspace.kpi_documents,pm_workspace.kpi_receipts,pm_workspace.kpi_audit from public,anon,authenticated;
grant select,insert,update on pm_workspace.kpi_documents to pm_kpi_server;
grant select,insert on pm_workspace.kpi_receipts,pm_workspace.kpi_audit to pm_kpi_server;
create policy kpi_documents_runtime on pm_workspace.kpi_documents to pm_kpi_server using(kind<>'system') with check(kind<>'system');
create policy kpi_gate_read on pm_workspace.kpi_documents for select to pm_kpi_server,pm_workspace_writer using(kind='system');
grant select on pm_workspace.kpi_documents to pm_workspace_writer;
create policy kpi_receipts_read on pm_workspace.kpi_receipts for select to pm_kpi_server using(true);
create policy kpi_receipts_append on pm_workspace.kpi_receipts for insert to pm_kpi_server with check(true);
create policy kpi_audit_read on pm_workspace.kpi_audit for select to pm_kpi_server using(true);
create policy kpi_audit_append on pm_workspace.kpi_audit for insert to pm_kpi_server with check(true);
grant select,insert,update,delete on public.kpis to pm_kpi_server;
grant select on public.teams to pm_kpi_server;
create policy pm_server_kpis on public.kpis to pm_kpi_server using(true) with check(true);
create policy pm_server_teams on public.teams for select to pm_kpi_server using(true);
-- Closed until the copied-data pilot and cutover checks pass. Only an operator can change it.
insert into pm_workspace.kpi_documents(kind,id,body) values('system','writes','{"readOnly":true}');
comment on table pm_workspace.kpi_audit is 'Immutable to application roles, including PM users. Retain at least 24 calendar months. Purge only through an operator-reviewed maintenance transaction.';
comment on table pm_workspace.kpi_receipts is 'Durable retry evidence: never expire while clients can retry the request.';
