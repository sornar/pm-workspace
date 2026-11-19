import { writeFileSync } from 'node:fs';

// Verification requires the provider's run and job evidence for this receipt.
const coreChecks = [
  ['UNIT', 'UNIT_OUTCOME'],
  ['KPI', 'KPI_OUTCOME'],
  ['LINT', 'LINT_OUTCOME'],
  ['TYPECHECK', 'TYPECHECK_OUTCOME'],
  ['BUILD', 'BUILD_OUTCOME'],
  ['POSTGRES', 'POSTGRES_OUTCOME'],
  ['CSV_REPEAT', 'CSV_OUTCOME'],
] as const;

function status(value: string | undefined) {
  if (value === 'success') return 'PASS';
  if (value === 'failure') return 'FAIL';
  if (value === 'cancelled') return 'CANCELLED';
  if (value === 'skipped') return 'SKIPPED';
  return 'NOT_RUN';
}

const e2eShards = [
  ['1/4', 'E2E_SHARD_1_OUTCOME'],
  ['2/4', 'E2E_SHARD_2_OUTCOME'],
  ['3/4', 'E2E_SHARD_3_OUTCOME'],
  ['4/4', 'E2E_SHARD_4_OUTCOME'],
].map(([shard, envKey]) => ({ shard, status: status(process.env[envKey]) }));
const incompleteStatuses = ['FAIL', 'CANCELLED', 'NOT_RUN', 'SKIPPED'] as const;
const e2eStatus = incompleteStatuses.find(outcome => e2eShards.some(shard => shard.status === outcome)) ?? 'PASS';
const steps = [
  ...coreChecks.map(([check, envKey]) => ({ check, status: status(process.env[envKey]) })),
  { check: 'E2E', status: e2eStatus },
];

const gitSha = process.env.GITHUB_SHA ?? '';
const runId = process.env.GITHUB_RUN_ID ?? '';
const event = process.env.GITHUB_EVENT_NAME;
const shaValid = /^[a-f0-9]{40}$/i.test(gitSha);
const runValid = /^\d+$/.test(runId);
const eventValid = event === 'push' || event === 'pull_request';
const coreJobStatus = status(process.env.CORE_JOB_OUTCOME);
const receipt = {
  schema: 'smartkpi.ci-release-evidence.v1',
  gitCommitSha: shaValid ? gitSha : null,
  githubRunId: runValid ? runId : null,
  event: eventValid ? event : null,
  hostVerification: 'REQUIRES_GITHUB_RUN',
  steps,
  coreJobStatus,
  e2eShards,
  ciPassed: shaValid && runValid && eventValid && coreJobStatus === 'PASS' && steps.every(step => step.status === 'PASS'),
  pmUatVerified: false,
  productionApproved: false,
};
writeFileSync('release-evidence.ci.json', JSON.stringify(receipt, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
if (!receipt.ciPassed) process.exitCode = 1;
