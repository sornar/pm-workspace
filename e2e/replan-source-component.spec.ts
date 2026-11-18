import path from 'node:path';
import {mkdirSync} from 'node:fs';
import {test,expect} from '@playwright/test';
import {buildPlanningFocus} from '../tests/support/build-planning-focus';
import type {} from '../tests/support/planning-focus-harness';

let bundle:string;
test.beforeAll(async({browserName},workerInfo)=>{
 if(browserName!=='chromium')throw new Error('This synthetic component test requires Chromium');
 const output=workerInfo.project.outputDir;mkdirSync(output,{recursive:true});
 bundle=path.join(output,`replan-source-${workerInfo.workerIndex}.js`);await buildPlanningFocus(bundle);
});
test.beforeEach(async({page})=>{
 await page.route('**/*',route=>route.abort());await page.goto('about:blank');await page.addScriptTag({path:bundle});
 await page.evaluate(()=>window.__planningFocus.start({sourceProject:true}));
});
test.afterEach(async({page})=>{if(!page.isClosed())await page.evaluate(()=>window.__planningFocus?.dispose());});

test('normal runtime explains why a Project Replan cannot be submitted',async({page})=>{
 const dialog=page.getByRole('dialog',{name:'Create project FTE plan',exact:true});
 await expect(dialog.getByRole('button',{name:'Create draft',exact:true})).toBeDisabled();
 await expect(dialog.getByRole('status')).toContainText('unavailable');
 expect(await page.evaluate(()=>window.__planningFocus.commands())).toEqual([]);
});

test('untouched title follows a fresh Project and edited title requires a decision',async({page})=>{
 const dialog=page.getByRole('dialog',{name:'Create project FTE plan',exact:true});
 const title=dialog.getByRole('textbox',{name:'Project name *',exact:true});
 await page.evaluate(()=>window.__planningFocus.set({projectTitle:'Latest source title',projectVersion:2}));
 await expect(title).toHaveValue('Latest source title');
 await title.fill('My title');
 await page.evaluate(()=>window.__planningFocus.set({projectTitle:'Changed again',projectVersion:3}));
 await expect(title).toHaveValue('My title');
 await expect(dialog.getByText('Changed again',{exact:true})).toBeVisible();
 await dialog.getByRole('button',{name:'Keep my project name',exact:true}).click();
 await expect(title).toHaveValue('My title');
 await expect(dialog.getByRole('button',{name:'Create draft',exact:true})).toBeDisabled();
});

test('losing and restoring Project visibility preserves edits without displaying them while unavailable',async({page})=>{
 const dialog=page.getByRole('dialog',{name:'Create project FTE plan',exact:true});
 const title=dialog.getByRole('textbox',{name:'Project name *',exact:true});
 await title.fill('My retained title');
 await page.evaluate(()=>window.__planningFocus.set({sourceProject:false}));
 await expect(dialog.getByRole('status')).toContainText('unavailable');
 await expect(dialog.getByRole('status')).toBeFocused();
 await expect(dialog.getByRole('textbox',{name:'Project name *',exact:true})).toHaveCount(0);
 await page.evaluate(()=>window.__planningFocus.set({sourceProject:true}));
 await expect(title).toHaveValue('My retained title');
 await expect(title).toBeFocused();
 expect(await page.evaluate(()=>window.__planningFocus.commands())).toEqual([]);
});

test('the isolated fixture submits reviewed version and the explicitly retained value',async({page})=>{
 await page.evaluate(()=>window.__planningFocus.set({syntheticReplanFixture:true}));
 const dialog=page.getByRole('dialog',{name:'Create project FTE plan',exact:true});
 const title=dialog.getByRole('textbox',{name:'Project name *',exact:true});
 await title.fill('My proposal');
 await page.evaluate(()=>window.__planningFocus.set({projectTitle:'Another source',projectVersion:2}));
 await expect(dialog.getByRole('button',{name:'Create draft',exact:true})).toBeDisabled();
 await dialog.getByRole('button',{name:'Keep my project name',exact:true}).click();
 await dialog.getByRole('button',{name:'Create draft',exact:true}).click();
 const commands=await page.evaluate(()=>window.__planningFocus.commands());
 expect(commands).toHaveLength(1);
 expect(commands[0]).toMatchObject({type:'CREATE_PROJECT_PLAN',projectId:'synthetic-project',reviewedProjectVersion:2,title:'My proposal'});
});

test('switching accounts does not expose another actor’s form edits',async({page})=>{
 const dialog=page.getByRole('dialog',{name:'Create project FTE plan',exact:true});
 await dialog.getByRole('textbox',{name:'Project name *',exact:true}).fill('Private synthetic edit');
 await page.evaluate(()=>window.__planningFocus.set({actorId:'synthetic-other'}));
 await expect(dialog.getByRole('textbox',{name:'Project name *',exact:true})).toHaveValue('Old source title');
 await expect(dialog.getByText('Private synthetic edit')).toHaveCount(0);
});

test('returning to planning in the same tab restores the owner’s unsent edit',async({page})=>{
 const dialog=page.getByRole('dialog',{name:'Create project FTE plan',exact:true});
 await dialog.getByRole('textbox',{name:'Project name *',exact:true}).fill('Saved in this tab');
 await page.evaluate(()=>window.__planningFocus.set({showPlanning:false}));
 await page.evaluate(()=>window.__planningFocus.set({showPlanning:true}));
 await expect(dialog.getByRole('textbox',{name:'Project name *',exact:true})).toHaveValue('Saved in this tab');
});

test('title and owner conflicts have distinct accessible actions',async({page})=>{
 const dialog=page.getByRole('dialog',{name:'Create project FTE plan',exact:true});
 await dialog.getByRole('textbox',{name:'Project name *',exact:true}).fill('My title');
 await dialog.getByRole('combobox',{name:'Project owner *',exact:true}).selectOption('synthetic-other');
 await page.evaluate(()=>window.__planningFocus.set({projectTitle:'Changed title',projectOwnerId:'synthetic-third',projectVersion:2}));
 await expect(dialog.getByRole('button',{name:'Keep my project name',exact:true})).toBeVisible();
 await expect(dialog.getByRole('button',{name:'Use latest project owner',exact:true})).toBeVisible();
 await dialog.getByRole('button',{name:'Use latest project owner',exact:true}).click();
 await expect(dialog.getByRole('combobox',{name:'Project owner *',exact:true})).toHaveValue('synthetic-third');
 await expect(dialog.getByRole('button',{name:'Keep my project name',exact:true})).toBeVisible();
});

test('the disabled Replan state is explained in Thai',async({page})=>{
 await page.evaluate(()=>window.__planningFocus.set({language:'th'}));
 const dialog=page.getByRole('dialog',{name:'สร้างแผน FTE โปรเจกต์',exact:true});
 await expect(dialog.getByRole('status')).toContainText('ยังสร้างแผนจากโปรเจกต์เดิมไม่ได้');
 await expect(dialog.getByRole('button',{name:'สร้างฉบับร่าง',exact:true})).toBeDisabled();
});
