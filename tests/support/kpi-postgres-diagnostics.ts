import type {Client} from 'pg';

// Traverse only explicit causal links; transactionErrors is non-enumerable.
export function hasKpiDiagnostic(value: unknown, expected: {code: string; constraint?: string; name?: string}): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const item = pending.pop();
    if (typeof item !== 'object' || item === null || seen.has(item)) continue;
    seen.add(item);
    if (Array.isArray(item)) {
      pending.push(...item);
      continue;
    }
    const props = Object.getOwnPropertyDescriptors(item);
    if (props.code?.value === expected.code &&
        (expected.constraint === undefined || props.constraint?.value === expected.constraint) &&
        (expected.name === undefined || props.name?.value === expected.name)) return true;
    for (const key of ['transactionErrors', 'errors', 'cause']) {
      if (props[key] && 'value' in props[key]) pending.push(props[key].value);
    }
  }
  return false;
}

export async function snapshotKpiLedger(admin: Client): Promise<Record<string, unknown[]>> {
  const result: Record<string, unknown[]> = {};
  for (const table of ['public.kpis', 'pm_workspace.kpi_documents', 'pm_workspace.kpi_receipts', 'pm_workspace.kpi_audit']) {
    // These names are fixed test constants; they are never supplied by a caller.
    const query = await admin.query(`select to_jsonb(t) as row from ${table} t order by to_jsonb(t)::text`);
    result[table] = query.rows.map(item => item.row);
  }
  return result;
}
