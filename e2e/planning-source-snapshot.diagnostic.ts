import path from 'node:path';
import {mkdirSync} from 'node:fs';
import {test,expect} from '@playwright/test';
import {buildPlanningFocus} from '../tests/support/build-planning-focus';
import type {} from '../tests/support/planning-focus-harness';

// Passing here records a counterexample; it is not a security or release gate.
let bundle:string;
test.beforeAll(async({browserName},workerInfo)=>{
 if(browserName!=='chromium')throw new Error('This synthetic source check requires Chromium');
 const output=workerInfo.project.outputDir;mkdirSync(output,{recursive:true});
 bundle=path.join(output,`planning-source-${workerInfo.workerIndex}.js`);await buildPlanningFocus(bundle);
});
test.beforeEach(async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',route=>route.abort());await page.goto('about:blank');await page.addScriptTag({path:bundle});
 if(!await page.evaluate(()=>Boolean(window.__planningFocus)))throw new Error('Synthetic harness did not initialize: '+errors.join('; '));
 await page.evaluate(()=>window.__planningFocus.start({sourceProject:true}));
});
test.afterEach(async({page})=>{if(!page.isClosed())await page.evaluate(()=>window.__planningFocus?.dispose());});

for(const edited of [false,true])test(`diagnostic: ${edited?'edited':'untouched'} source title after a newer project appears`,async({page})=>{
 const dialog=page.getByRole('dialog',{name:'Create project FTE plan',exact:true});
 const title=dialog.getByRole('textbox',{name:'Project name *',exact:true});await expect(title).toHaveValue('Old source title');
 if(edited)await title.fill('User-edited title');
 await page.evaluate(()=>window.__planningFocus.set({scopeFresh:false}));await expect(dialog).not.toBeVisible();
 await page.evaluate(()=>window.__planningFocus.set({scopeFresh:true,projectTitle:'New source title',projectVersion:2}));
 expect(await page.evaluate(()=>window.__planningFocus.snapshot())).toMatchObject({projectTitle:'New source title',projectVersion:2});
 await expect(title).toHaveValue(edited?'User-edited title':'Old source title');
 await dialog.getByRole('button',{name:'Create draft',exact:true}).click();
 const commands=await page.evaluate(()=>window.__planningFocus.commands());
 expect(commands).toHaveLength(1);
 expect(commands[0]).toMatchObject({type:'CREATE_PROJECT_PLAN',projectId:'synthetic-project',title:edited?'User-edited title':'Old source title'});
});
