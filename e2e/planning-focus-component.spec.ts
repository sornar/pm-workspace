import path from 'node:path';
import {mkdirSync} from 'node:fs';
import {test,expect} from '@playwright/test';
import {buildPlanningFocus} from '../tests/support/build-planning-focus';
import type {} from '../tests/support/planning-focus-harness';

let bundle:string;
test.beforeAll(async({browserName},workerInfo)=>{
 if(browserName!=='chromium')throw new Error('This synthetic focus check requires Chromium');
 const output=workerInfo.project.outputDir;mkdirSync(output,{recursive:true});
 bundle=path.join(output,`planning-focus-${workerInfo.workerIndex}.js`);await buildPlanningFocus(bundle);
});
test.beforeEach(async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',route=>route.abort());await page.goto('about:blank');await page.addScriptTag({path:bundle});
 if(!await page.evaluate(()=>Boolean(window.__planningFocus)))throw new Error('Synthetic harness did not initialize: '+errors.join('; '));
 await page.evaluate(()=>window.__planningFocus.start());
});
test.afterEach(async({page})=>{if(!page.isClosed())await page.evaluate(()=>window.__planningFocus?.dispose());});

test('displaced planning focus moves to the unavailable status',async({page})=>{
 const status=page.getByRole('combobox',{name:'Status',exact:true});await status.focus();await expect(status).toBeFocused();
 await page.evaluate(()=>window.__planningFocus.set({scopeFresh:false}));
 await expect(page.getByTestId('scope-status')).toBeFocused();
 await page.evaluate(()=>window.__planningFocus.set({scopeFresh:true,planningPresent:false}));
 const heading=page.getByRole('heading',{name:'Planning information unavailable',exact:true});
 await expect(heading).toBeVisible();await expect(heading).toBeFocused();
});

test('displaced planning focus returns to the filter after successful refresh',async({page})=>{
 const status=page.getByRole('combobox',{name:'Status',exact:true});await status.focus();await expect(status).toBeFocused();
 await page.evaluate(()=>window.__planningFocus.set({scopeFresh:false}));await expect(page.getByTestId('scope-status')).toBeFocused();
 await page.evaluate(()=>window.__planningFocus.set({scopeFresh:true}));await expect(status).toBeFocused();
});

test('an outside focus is not displaced by unavailable planning',async({page})=>{
 const outside=page.getByTestId('outside');await outside.focus();await expect(outside).toBeFocused();
 await page.evaluate(()=>window.__planningFocus.set({scopeFresh:false}));
 await page.evaluate(()=>window.__planningFocus.set({scopeFresh:true,planningPresent:false}));
 await expect(page.getByRole('heading',{name:'Planning information unavailable',exact:true})).toBeVisible();await expect(outside).toBeFocused();
});

test('a user can move focus elsewhere while scope is refreshing',async({page})=>{
 const status=page.getByRole('combobox',{name:'Status',exact:true});await status.focus();await expect(status).toBeFocused();
 await page.evaluate(()=>window.__planningFocus.set({scopeFresh:false}));
 const outside=page.getByTestId('outside');await outside.focus();await expect(outside).toBeFocused();
 await page.evaluate(()=>window.__planningFocus.set({scopeFresh:true,planningPresent:false}));
 await expect(page.getByRole('heading',{name:'Planning information unavailable',exact:true})).toBeVisible();await expect(outside).toBeFocused();
});

test('directly unavailable planning returns focus when data becomes available',async({page})=>{
 const status=page.getByRole('combobox',{name:'Status',exact:true});await status.focus();
 await page.evaluate(()=>window.__planningFocus.set({planningPresent:false}));
 await expect(page.getByRole('heading',{name:'Planning information unavailable',exact:true})).toBeFocused();
 await page.evaluate(()=>window.__planningFocus.set({planningPresent:true}));await expect(status).toBeFocused();
});

test('clicking a nonfocusable area outside planning cancels automatic focus',async({page})=>{
 const status=page.getByRole('combobox',{name:'Status',exact:true});await status.focus();
 await page.evaluate(()=>window.__planningFocus.set({scopeFresh:false}));await expect(page.getByTestId('scope-status')).toBeFocused();
 await page.getByTestId('outside-static').click();
 await page.evaluate(()=>window.__planningFocus.set({scopeFresh:true}));await expect(status).not.toBeFocused();
});

test('focus and unsaved input return to a paused planning dialog',async({page})=>{
 await page.getByRole('button',{name:'New blank plan',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Create project FTE plan'}),name=dialog.getByLabel('Project name *',{exact:true});
 await name.fill('Synthetic unsaved input');await expect(name).toBeFocused();
 await page.evaluate(()=>window.__planningFocus.set({scopeFresh:false}));await expect(dialog).not.toBeVisible();await expect(page.getByTestId('scope-status')).toBeFocused();
 await page.evaluate(()=>window.__planningFocus.set({scopeFresh:true}));await expect(name).toHaveValue('Synthetic unsaved input');await expect(name).toBeFocused();
});

test('a draft plan still emits its existing submit command',async({page})=>{
 await page.getByRole('button',{name:'Submit',exact:true}).click();
 expect(await page.evaluate(()=>window.__planningFocus.commands())).toEqual([{type:'SUBMIT_PROJECT_PLAN',id:'synthetic-plan',version:1}]);
});
