begin;

create index if not exists user_team_access_team_idx
  on public.user_team_access(team_name);

commit;
