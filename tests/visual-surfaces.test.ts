import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=(path:string)=>readFileSync(path,'utf8');

test('surface tokens separate ordinary containment from floating elevation',()=>{
 const tokens=read('public/design-tokens.css');
 assert.match(tokens,/--elevation-flat:\s*none/);
 assert.match(tokens,/--elevation-contained:\s*none/);
 assert.match(tokens,/--elevation-floating:/);
 for(const key of ['--space-section','--space-group','--space-field','--table-cell-block'])assert.ok(tokens.includes(key+':'),key);
 assert.match(read('src/app/brand.css'),/--shadow:var\(--elevation-contained\)/);
 assert.match(read('integrations/smartkpi/pm-theme.css'),/var\(--elevation-floating\)/);
});

test('decorative login stripe and KPI summary pseudo-elements are removed at source',()=>{
 const brand=read('src/app/brand.css');
 const kpi=read('integrations/smartkpi/style.css');
 const html=read('integrations/smartkpi/index.html');
 assert.doesNotMatch(brand,/\.login-card\{[^}]*border-top:4px/);
 assert.doesNotMatch(kpi,/\.card-summary::(?:before|after)\s*\{/);
 assert.doesNotMatch(html,/Performance workspace|<span class="evaluation-section-kicker">(?:Rating Decision|Review Comments)/);
 assert.match(html,/<h1 id="appTitle" tabindex="-1">Team KPI Tracking<\/h1>/);
 assert.match(html,/<fieldset class="evaluation-fieldset">\s*<legend>Evaluation Summary<\/legend>/);
 assert.match(html,/class="table-responsive" tabindex="0" role="region" aria-label="KPI records table"/);
});

test('nested form groups and planning tasks use dividers rather than card shells',()=>{
 const kpi=read('integrations/smartkpi/pm-theme.css');
 const planning=read('src/components/workspace/project-planning.css');
 assert.match(kpi,/\.modal-form fieldset[^}]*border-radius:0/s);
 assert.match(kpi,/\.evaluation-workflow-card[^}]*box-shadow:var\(--elevation-flat\)/s);
 assert.match(planning,/\.planning-task\{[^}]*border:0/);
 assert.match(planning,/\.planning-task\{[^}]*border-top:1px solid var\(--line\)/);
 assert.match(planning,/\.planning-editor-footer\{position:sticky/);
});
