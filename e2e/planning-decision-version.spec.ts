import path from 'node:path';
import {mkdirSync} from 'node:fs';
import {test,expect} from '@playwright/test';
import {buildPlanningFocus} from '../tests/support/build-planning-focus';
import type {} from '../tests/support/planning-focus-harness';

let bundle:string;
test.beforeAll(async({browserName},workerInfo)=>{
 if(browserName!=='chromium')throw new Error('This synthetic decision check requires Chromium');
 const output=workerInfo.project.outputDir;mkdirSync(output,{recursive:true});
 bundle=path.join(output,`planning-decision-${workerInfo.workerIndex}.js`);await buildPlanningFocus(bundle);
});
test.beforeEach(async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',route=>route.abort());await page.goto('about:blank');await page.addScriptTag({path:bundle});
 if(!await page.evaluate(()=>Boolean(window.__planningFocus)))throw new Error('Synthetic harness did not initialize: '+errors.join('; '));
 await page.evaluate(()=>window.__planningFocus.start());
});
test.afterEach(async({page})=>{if(!page.isClosed())await page.evaluate(()=>window.__planningFocus?.dispose());});

const scenarios=[
 {section:'templates',button:'Publish',dialog:'Publish template',type:'DECIDE_PROJECT_TEMPLATE',id:'synthetic-template',approved:true},
 {section:'templates',button:'Return',dialog:'Return for revision',type:'DECIDE_PROJECT_TEMPLATE',id:'synthetic-template',approved:false},
 {section:'plans',button:'Approve plan',dialog:'Approve project plan',type:'DECIDE_PROJECT_PLAN',id:'synthetic-plan',approved:true},
 {section:'plans',button:'Return',dialog:'Return for revision',type:'DECIDE_PROJECT_PLAN',id:'synthetic-plan',approved:false}
] as const;
const warning='This item changed during review. Close and review the latest version before deciding. Your reason remains here until you close.';

for(const scenario of scenarios){
 test(`decision version change blocks ${scenario.section} ${scenario.button} and preserves the typed reason`,async({page})=>{
  await page.evaluate(section=>window.__planningFocus.set({section,status:'SUBMITTED'}),scenario.section);
  await page.getByRole('button',{name:scenario.button,exact:true}).click();
  const dialog=page.getByRole('dialog',{name:scenario.dialog,exact:true});const reason=dialog.getByRole('textbox',{name:'Reason',exact:true});
  await reason.fill('Synthetic review reason');
  await page.evaluate(()=>window.__planningFocus.set({scopeFresh:false}));await expect(dialog).not.toBeVisible();
  await page.evaluate(()=>window.__planningFocus.set({scopeFresh:true,version:2}));await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('alert')).toContainText(warning);await expect(reason).toHaveValue('Synthetic review reason');
  await expect(dialog.getByRole('button',{name:'Confirm decision',exact:true})).toBeDisabled();
  await dialog.locator('form').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  expect(await page.evaluate(()=>window.__planningFocus.commands())).toEqual([]);
 });

 test(`decision version unchanged preserves ${scenario.section} ${scenario.button} after refresh`,async({page})=>{
  await page.evaluate(section=>window.__planningFocus.set({section,status:'SUBMITTED'}),scenario.section);
  await page.getByRole('button',{name:scenario.button,exact:true}).click();
  const dialog=page.getByRole('dialog',{name:scenario.dialog,exact:true});const reason=dialog.getByRole('textbox',{name:'Reason',exact:true});
  await reason.fill('Synthetic review reason');await page.evaluate(()=>window.__planningFocus.set({scopeFresh:false}));await expect(dialog).not.toBeVisible();
  await page.evaluate(()=>window.__planningFocus.set({scopeFresh:true}));
  await expect(reason).toHaveValue('Synthetic review reason');
  await expect(dialog.getByRole('button',{name:'Confirm decision',exact:true})).toBeEnabled();
  await dialog.getByRole('button',{name:'Confirm decision',exact:true}).click();
  expect(await page.evaluate(()=>window.__planningFocus.commands())).toEqual([{type:scenario.type,id:scenario.id,version:1,approved:scenario.approved,reason:'Synthetic review reason'}]);
 });
}

test('decision version change remains blocked after a later version reversal until review is reopened',async({page})=>{
 await page.evaluate(()=>window.__planningFocus.set({section:'plans',status:'SUBMITTED'}));
 await page.getByRole('button',{name:'Approve plan',exact:true}).click();
 let dialog=page.getByRole('dialog',{name:'Approve project plan',exact:true});await dialog.getByRole('textbox',{name:'Reason',exact:true}).fill('Keep for review');
 await page.evaluate(()=>window.__planningFocus.set({version:2}));await expect(dialog.getByRole('alert')).toContainText(warning);
 await page.evaluate(()=>window.__planningFocus.set({version:1}));await expect(dialog.getByRole('button',{name:'Confirm decision',exact:true})).toBeDisabled();
 await page.evaluate(()=>window.__planningFocus.set({version:2}));await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
 await page.getByRole('button',{name:'Approve plan',exact:true}).click();dialog=page.getByRole('dialog',{name:'Approve project plan',exact:true});
 await expect(dialog.getByRole('textbox',{name:'Reason',exact:true})).toHaveValue('');await dialog.getByRole('button',{name:'Confirm decision',exact:true}).click();
 expect(await page.evaluate(()=>window.__planningFocus.commands())).toEqual([{type:'DECIDE_PROJECT_PLAN',id:'synthetic-plan',version:2,approved:true,reason:''}]);
});
