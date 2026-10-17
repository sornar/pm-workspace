import test from 'node:test';
import assert from 'node:assert/strict';
import {fteLabel} from '../src/lib/i18n/fte-labels.ts';
import {FTE_WEEK_STATUSES,CAPACITY_REASONS,BACKFILL_REASONS} from '../src/domain/fte-model.ts';
test('FTE status, reason and mode labels are bilingual without translating user content',()=>{
 for(const code of [...FTE_WEEK_STATUSES,...CAPACITY_REASONS,...BACKFILL_REASONS,'REQUESTED','APPROVED','REJECTED','CANCELLED','PENDING','OVERRIDDEN','DURATION','CLOCK']){assert.notEqual(fteLabel(code,'th'),code);assert.ok(fteLabel(code,'en'));}
 assert.equal(fteLabel('Unknown user content','th'),'Unknown user content');
 assert.equal(fteLabel('READY_FOR_PM','en'),'Ready for PM');
});
