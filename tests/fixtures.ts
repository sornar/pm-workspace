import type { State, Task, Member, Envelope, Command } from '../src/domain/model.ts';
import {emptyFteState} from '../src/domain/fte-model.ts';
export const NOW = '2026-09-12T03:00:00.000Z';
export const member = (id: string, role: 'PM' | 'MEMBER' = 'MEMBER'): Member => ({ id, name: id, email: `${id}@gmail.com`, googleSub: `sub-${id}`, role, active: true, version: 1, createdAt: NOW, defaultWeeklyCapacityHours:null });
export const task = (id = 'task1', ownerId = 'alice', extra: Partial<Task> = {}): Task => ({id, title: 'Sample task', description:'', workstream:'MASTER_DATA', projectId:'', ownerId, priority:'NORMAL', plannedStartDate:'', dueDate:'2026-09-13', status:'NOT_STARTED', requiresReview:false, workType:'BAU', estimatedHours:null, version:1, createdBy:'pm', createdAt:NOW, updatedAt:NOW, ...extra});
export const fixture = (): State => ({members:[member('pm','PM'),member('alice'),member('bob')], projects:[], tasks:[task(), task('task2','bob')], links:[], updates:[], activity:[], fte:emptyFteState()});
export const envelope = (command: Command, requestId: string = crypto.randomUUID()): Envelope => ({requestId, command});
