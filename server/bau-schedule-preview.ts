import {bauDueDate, previewBauOccurrences, type BauOccurrence} from '../src/domain/bau-recurrence.ts';
import {dateOnly, fail} from '../src/domain/validation.ts';
import {getCalendar,shiftCalendarDate} from '../src/domain/work-calendar.ts';
import type {BauSchedule, BauSnapshot, BauTaskTemplate} from './bau-service.ts';

export interface BauScheduleOccurrence extends Omit<BauOccurrence, 'status'> {
  status: BauOccurrence['status'] | 'GENERATED' | 'SKIPPED' | 'BLOCKED';
  task: BauTaskTemplate;
  scheduleVersion: number;
  taskId?: string;
  reason?: string;
}
export interface BauOccurrencePageOptions {limit?:number;after?:string;}

export function requiredBauDate(value: unknown): string {
  if (typeof value !== 'string') fail('VALIDATION', 'A recurrence date is required.');
  const parsed = dateOnly(value);
  if (!parsed) fail('VALIDATION', 'A recurrence date is required.');
  return parsed;
}

/** Filter effective intervals and cursor before a bounded nominal-date page. */
export function previewBauSchedule(
  snapshot: BauSnapshot,
  source: BauSchedule,
  window: {start: string; endExclusive: string},
  asOfDate: string,
  options:BauOccurrencePageOptions={},
): {items: BauScheduleOccurrence[]; hasMore: boolean;nextCursor:string|null} {
  const start = requiredBauDate(window.start), end = requiredBauDate(window.endExclusive);
  const days = (Date.parse(end) - Date.parse(start)) / 86400000;
  if (days < 1 || days > 366) fail('VALIDATION', 'Recurrence window must be 1–366 days.');
  const limit=options.limit??100;
  if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail('VALIDATION','Occurrence page limit must be 1–100.');
  const after=options.after===undefined?null:requiredBauDate(options.after);
  if(after&&(after<start||after>=end))fail('VALIDATION','Occurrence cursor is outside this window.');
  const cursorStart=after?shiftCalendarDate(after,1):start;
  const asOf = requiredBauDate(asOfDate), calendar = getCalendar(snapshot.state);
  if (!source.segments?.length || !snapshot.ledger.overrides) {
    fail('STATE_DATA', 'Recurring schedule versions or overrides are unavailable.', 503);
  }
  const segments = source.segments;
  const items: BauScheduleOccurrence[] = [];
  let hasMore = false;
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index], next = segments[index + 1];
    if (next && next.effectiveFrom <= segment.effectiveFrom) {
      fail('STATE_DATA', 'Recurring version intervals are not ordered.', 503);
    }
    const intervalStart=[start,cursorStart,segment.effectiveFrom].sort().at(-1)!;
    const from = [intervalStart, segment.rule.anchor].sort().at(-1)!;
    const until = next && next.effectiveFrom < end ? next.effectiveFrom : end;
    if (intervalStart >= until) continue;
    const candidates=new Map<string,BauOccurrence>();
    if(from<until){
      const page = previewBauOccurrences({
        rule: segment.rule, dueRule: segment.dueRule, window: {start: from, endExclusive: until},
        calendar, asOfDate: asOf, limit: 100,
      });
      hasMore ||= page.hasMore;
      for(const row of page.items)candidates.set(row.originalRecurrenceId,row);
    }
    // Explicitly retained exceptions are slots, not a rewrite of the rule's anchor/COUNT/end.
    if(segment.retainedDates!==undefined){
      if(!Array.isArray(segment.retainedDates)||new Set(segment.retainedDates).size!==segment.retainedDates.length)
        fail('STATE_DATA','Invalid retained recurrence slots.',503);
      for(const value of segment.retainedDates){
        let date:string;
        try{date=requiredBauDate(value);}catch{fail('STATE_DATA','Invalid retained recurrence slot.',503);}
        if(date<intervalStart||date>=until)continue;
        const dueDate=bauDueDate(date,segment.dueRule,calendar);
        candidates.set(date,{originalRecurrenceId:date,nominalDate:date,startDate:date,dueDate,
          status:date>asOf?'FUTURE':dueDate<asOf?'OVERDUE_UNCREATED':'ELIGIBLE',canConfirm:date<=asOf,calendarVersion:calendar.version});
      }
    }
    for (const nominal of candidates.values()) {
      const identity = JSON.stringify([source.id, nominal.originalRecurrenceId]);
      const override = snapshot.ledger.overrides[identity];
      const generated = snapshot.ledger.occurrences[identity];
      const startDate = override?.startDate ?? nominal.startDate;
      const dueDate = generated?.dueDate ?? override?.dueDate ?? bauDueDate(startDate, segment.dueRule, calendar);
      const status: BauScheduleOccurrence['status'] = generated ? 'GENERATED'
        : override?.skipped ? 'SKIPPED' : source.status !== 'ACTIVE' ? 'BLOCKED'
          : startDate > asOf ? 'FUTURE' : dueDate < asOf ? 'OVERDUE_UNCREATED' : 'ELIGIBLE';
      items.push({
        ...nominal, startDate, dueDate, status,
        canConfirm: status === 'ELIGIBLE' || status === 'OVERDUE_UNCREATED',
        scheduleVersion: segment.version,
        task: {...segment.task, ...(override?.title !== undefined ? {title: override.title} : {}),
          ...(override?.ownerId !== undefined ? {ownerId: override.ownerId} : {})},
        ...(generated ? {taskId: generated.taskId} : {}),
        ...(override ? {reason: override.reason} : {}),
      });
    }
  }
  items.sort((a, b) => a.originalRecurrenceId.localeCompare(b.originalRecurrenceId));
  hasMore ||= items.length>limit;
  const page=items.slice(0,limit);
  return {items:page,hasMore,nextCursor:hasMore?page.at(-1)?.originalRecurrenceId??null:null};
}
