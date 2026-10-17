import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtureMigrationNames} from './support/postgres-fixture.ts';

test('isolated fixture keeps PM migrations after its legacy KPI prerequisite instead of replaying Supabase app bootstrap',()=>{
 const names=[
  '20260711000445_authenticated_team_editing.sql',
  '20260711010450_admin_mutation_rpcs.sql',
  '20260914093041_pm_workspace_control_store.sql',
  '20260914114607_retire_legacy_smartkpi_write_access.sql',
  '20260916230000_fte_plan_actual.sql',
  '20260924130000_data_api_privilege_hardening.sql',
  'README.md'
 ];
 assert.deepEqual(fixtureMigrationNames([...names].reverse()),[
  '20260914093041_pm_workspace_control_store.sql',
  '20260916230000_fte_plan_actual.sql',
  '20260924130000_data_api_privilege_hardening.sql'
 ]);
});
