import test from 'node:test';
import assert from 'node:assert/strict';
import {postgresFixture} from './support/postgres-fixture.ts';
import {fixture, envelope, NOW} from './fixtures.ts';
import {applyCommand} from '../src/domain/engine.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {emptyFteState} from '../src/domain/fte-model.ts';
import {planningData} from '../src/domain/planning-selectors.ts';
import {comparePlanAllocations} from '../src/domain/plan-comparison.ts';
import {readPmState, writePmState} from '../server/postgres-state.ts';
import type {State} from '../src/domain/model.ts';
import type {PlanningCommand, ProjectPlan, TemplateFields} from '../src/domain/planning-model.ts';

const run = (state: State, command: PlanningCommand, actor = 'alice') => {
  const input = command.type === 'CREATE_PROJECT_PLAN' && command.projectId && command.reviewedProjectVersion === undefined
    ? {...command, reviewedProjectVersion: state.projects.find(project => project.id === command.projectId)?.version}
    : command;
  return applyCommand(state, actor, envelope(input), NOW, undefined, {syntheticReplan:{allowProjectReplan:true}});
};

function planFrom(state: State, id: string): ProjectPlan {
  const plan = planningData(state, 'alice', false).plans.find(row => row.id === id);
  assert.ok(plan, `Expected planning document ${id}`);
  return plan;
}

function approvedProject(): {state: State; approvedPlanId: string} {
  const seed = materializeCurrent(fixture());
  seed.members.forEach(member => { member.defaultWeeklyCapacityHours = 40; });
  const fields: TemplateFields = {
    title: 'CP1 SQL fixture', description: '', teamId: 'MASTER_ORDER_ALLOCATION',
    workstream: 'MASTER_DATA', roles: ['Owner'], tasks: [
      {id: 'root', parentId: '', title: 'Parent', description: '', role: 'Owner',
        estimatedHours: 8, offsetDays: 0, durationDays: 1, priority: 'NORMAL',
        requiresReview: false, workstream: 'MASTER_DATA'},
      {id: 'leaf', parentId: 'root', title: 'Leaf', description: '', role: 'Owner',
        estimatedHours: 8, offsetDays: 0, durationDays: 1, priority: 'NORMAL',
        requiresReview: true, workstream: 'MASTER_DATA'}
    ]
  };
  let result = run(seed, {type: 'SAVE_PROJECT_TEMPLATE', fields});
  const templateId = result.result.id;
  result = run(result.state, {type: 'SUBMIT_PROJECT_TEMPLATE', id: templateId, version: 1});
  result = run(result.state, {type: 'DECIDE_PROJECT_TEMPLATE', id: templateId,
    version: 2, approved: true, reason: ''}, 'pm');
  result = run(result.state, {type: 'CREATE_PROJECT_PLAN', templateId,
    title: 'Approved project', startDate: '2026-09-14', ownerId: 'alice'});
  const approvedPlanId = result.result.id;
  let plan = planFrom(result.state, approvedPlanId);
  result = run(result.state, {type: 'SAVE_PROJECT_PLAN', id: plan.id, version: plan.version,
    fields: {...plan, allocations: [{taskId: 'leaf', memberId: 'alice',
      weekStart: '2026-09-14', hours: 8}]}});
  plan = planFrom(result.state, approvedPlanId);
  result = run(result.state, {type: 'SUBMIT_PROJECT_PLAN', id: plan.id, version: plan.version});
  plan = planFrom(result.state, approvedPlanId);
  assert.throws(() => run(result.state, {type: 'DECIDE_PROJECT_PLAN', id: plan.id,
    version: plan.version, approved: true, reason: ''}), /FORBIDDEN/);
  result = run(result.state, {type: 'DECIDE_PROJECT_PLAN', id: plan.id,
    version: plan.version, approved: true, reason: ''}, 'pm');
  // A separate later commitment makes the existing-project candidate overloaded.
  result.state.fte.planAllocations.push({id: 'cp1-unrelated-load', memberId: 'alice',
    weekStart: '2026-09-14', workType: 'ADHOC', taskId: '', plannedHours: 38,
    version: 1, createdBy: 'pm', createdAt: NOW, updatedAt: NOW});
  return {state: result.state, approvedPlanId};
}

test('CP1 SQL reload preserves approved baseline, isolates unsaved candidates and atomically saves and approves replans', async () => {
  const f = await postgresFixture();
  const scope = 'cp1-roundtrip';
  try {
    // The fixture supplies a new restricted login, never the application's production role.
    const login = new URL(f.runtimeUrl).username;
    assert.match(login, /^pm_test_[a-f0-9]+$/);
    await f.admin.query(`grant pm_workspace_writer to ${login}`);
    const client = await f.pool.connect();
    try {
      const persist = async (before: State, after: State, commit = true) => {
        await client.query('begin');
        try {
          await writePmState(client, scope, before, after);
          const visibleInTransaction = await readPmState(client, scope);
          await client.query(commit ? 'commit' : 'rollback');
          return visibleInTransaction;
        } catch (error) {
          await client.query('rollback');
          throw error;
        }
      };
      const seeded = approvedProject();
      const empty: State = {...structuredClone(seeded.state), members: [], projects: [],
        tasks: [], links: [], updates: [], activity: [], current: [], fte: emptyFteState()};
      await persist(empty, seeded.state);
      let stored = await readPmState(client, scope);
      const originalApproved = planFrom(stored, seeded.approvedPlanId);
      const originalFte = structuredClone(stored.fte);
      const projectId = stored.projects[0].id;
      const created = run(stored, {type: 'CREATE_PROJECT_PLAN', projectId,
        title: 'SQL replan', startDate: '2026-09-14', ownerId: 'alice'});
      const replanId = created.result.id;
      await persist(stored, created.state);
      stored = await readPmState(client, scope);
      const draft = planFrom(stored, replanId);
      assert.deepEqual(draft.baselineAllocations, draft.allocations);
      assert.equal(draft.baselineAllocations?.[0].hours, 8);
      const immutableBaseline = structuredClone(draft.baselineAllocations);
      const taskId = draft.allocations[0].taskId;
      const candidate: ProjectPlan = {...draft,
        tasks: draft.tasks.map(task => task.id === taskId ? {...task, estimatedHours: 5} : task),
        allocations: draft.allocations.map(allocation => ({...allocation, hours: 5})),
        overloadReason: 'Approved temporary peak during replan'};
      assert.deepEqual(comparePlanAllocations(draft.baselineAllocations!, candidate.allocations).summary,
        {baselineHours: 8, candidateHours: 5, netHours: -3, replacementHours: 0,
          releasedCapacityHours: 3, additionalCapacityHours: 0});
      assert.deepEqual(planFrom(await readPmState(client, scope), replanId), draft,
        'Editing or comparing an unsaved candidate must not persist a planning document');
      assert.throws(() => run(stored, {type: 'SAVE_PROJECT_PLAN', id: replanId,
        version: draft.version, fields: {...candidate, overloadReason: ''}}), /overload|reason/i);
      const saved = run(stored, {type: 'SAVE_PROJECT_PLAN', id: replanId,
        version: draft.version, fields: candidate}).state;
      const rolledBack = await persist(stored, saved, false);
      assert.equal(planFrom(rolledBack, replanId).allocations[0].hours, 5);
      assert.deepEqual(planFrom(await readPmState(client, scope), replanId), draft,
        'Rollback must discard the candidate and its reason together');
      await persist(stored, saved);
      stored = await readPmState(client, scope);
      const savedPlan = planFrom(stored, replanId);
      assert.equal(savedPlan.allocations[0].hours, 5);
      assert.equal(savedPlan.overloadReason, candidate.overloadReason);
      assert.deepEqual(savedPlan.baselineAllocations, immutableBaseline);
      assert.deepEqual(planFrom(stored, seeded.approvedPlanId), originalApproved);
      assert.deepEqual(stored.fte, originalFte, 'Save is not approval of committed FTE');
      assert.throws(() => run(stored, {type: 'SAVE_PROJECT_PLAN', id: replanId,
        version: draft.version, fields: candidate}), /CONFLICT/);
      const submitted = run(stored, {type: 'SUBMIT_PROJECT_PLAN', id: replanId,
        version: savedPlan.version}).state;
      await persist(stored, submitted);
      stored = await readPmState(client, scope);
      const submittedPlan = planFrom(stored, replanId);
      // CP1 allows a member to approve this existing-project replan, not a new-project plan.
      const approved = run(stored, {type: 'DECIDE_PROJECT_PLAN', id: replanId,
        version: submittedPlan.version, approved: true, reason: ''}).state;
      await persist(stored, approved, false);
      const afterRollback = await readPmState(client, scope);
      assert.equal(planFrom(afterRollback, replanId).status, 'SUBMITTED');
      assert.deepEqual(afterRollback.fte, originalFte);
      await persist(stored, approved);
      stored = await readPmState(client, scope);
      const finalPlan = planFrom(stored, replanId);
      assert.equal(finalPlan.status, 'APPROVED');
      assert.deepEqual(finalPlan.baselineAllocations, immutableBaseline);
      assert.deepEqual(planFrom(stored, seeded.approvedPlanId), originalApproved);
      assert.equal(stored.projects.length, 1);
      assert.equal(stored.fte.planAllocations.find(row => row.taskId === taskId)?.plannedHours, 5);
      assert.deepEqual(stored.fte.planAllocations.find(row => row.id === 'cp1-unrelated-load'),
        originalFte.planAllocations.find(row => row.id === 'cp1-unrelated-load'));
      assert.throws(() => run(stored, {type: 'SAVE_PROJECT_PLAN', id: replanId,
        version: finalPlan.version, fields: finalPlan}), /immutable|INVALID_STATE/i);
    } finally {
      client.release();
    }
  } finally {
    await f.close();
  }
});
