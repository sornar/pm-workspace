import path from 'node:path';
import {mkdirSync} from 'node:fs';
import {test,expect} from '@playwright/test';
import {buildActionScopeFocus} from '../tests/support/build-action-scope-focus';
import type {} from '../tests/support/action-scope-focus-harness';

let bundle:string;
test.beforeAll(async({browserName},workerInfo)=>{
 if(browserName!=='chromium')throw Error('Synthetic component test requires Chromium');
 mkdirSync(workerInfo.project.outputDir,{recursive:true});bundle=path.join(workerInfo.project.outputDir,`scope-focus-${workerInfo.workerIndex}.js`);await buildActionScopeFocus(bundle);
});
test.beforeEach(async({page})=>{
 await page.route('**/*',route=>route.abort());await page.goto('about:blank');await page.addScriptTag({path:bundle});
 await page.evaluate(()=>window.__actionScopeFocus.start());await expect(page.getByRole('link',{name:'เปิดรายการ'})).toBeVisible();
});
test.afterEach(async({page})=>{if(!page.isClosed())await page.evaluate(()=>window.__actionScopeFocus?.dispose());});

test('focused action transfers to pending and fresh statuses',async({page})=>{
 await page.getByRole('link',{name:'เปิดรายการ'}).focus();await page.evaluate(()=>window.__actionScopeFocus.pending());await expect(page.getByTestId('action-scope-state')).toBeFocused();
 await page.evaluate(()=>window.__actionScopeFocus.ready());await expect(page.locator('.action-center > p[role="status"]')).toBeFocused();
});

test('focus moved elsewhere is not pulled back on a fresh scope',async({page})=>{
 await page.getByRole('link',{name:'เปิดรายการ'}).focus();await page.evaluate(()=>window.__actionScopeFocus.pending());await expect(page.getByTestId('action-scope-state')).toBeFocused();
 const outside=page.getByRole('button',{name:'English',exact:true});await outside.focus();await page.evaluate(()=>window.__actionScopeFocus.ready());await expect(outside).toBeFocused();
});

for(const kind of ['owner','epoch'] as const)test(`a mismatched ${kind} never shows old action rows`,async({page})=>{
 await page.evaluate(value=>window.__actionScopeFocus.mismatch(value),kind);await expect(page.getByTestId('action-scope-state')).toBeVisible();
 await expect(page.getByRole('heading',{name:'Synthetic A'})).toHaveCount(0);await expect(page.getByRole('button',{name:'ลองอีกครั้ง',exact:true})).toBeVisible();
});

test('focus survives a direct fresh-scope replacement without a pending frame',async({page})=>{
 await page.getByRole('link',{name:'เปิดรายการ'}).focus();await page.evaluate(()=>window.__actionScopeFocus.renew());
 await expect(page.locator('.action-center > p[role="status"]')).toBeFocused();
});
