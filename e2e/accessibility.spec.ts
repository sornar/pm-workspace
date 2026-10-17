import {test,expect,type Page} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const WCAG_TAGS=['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22a','wcag22aa'];

async function login(page:Page){
 await page.goto('/');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.getByRole('button',{name:'English',exact:true}).click();
}

async function audit(page:Page,route:string){
 await page.goto(route);
 await page.waitForLoadState('domcontentloaded');
 const results=await new AxeBuilder({page}).withTags(WCAG_TAGS).analyze();
 const blocking=results.violations
  .filter(item=>item.impact==='critical'||item.impact==='serious')
  .map(item=>({id:item.id,impact:item.impact,help:item.help,nodes:item.nodes.map(node=>node.target)}));
 expect(blocking,route+' has serious or critical accessibility violations').toEqual([]);
}

test('global search palette has no serious or critical WCAG violations',async({page})=>{
 await page.setViewportSize({width:1280,height:800});
 await login(page);
 await page.keyboard.press('Control+K');
 const dialog=page.getByRole('dialog',{name:'Search workspace'});
 await expect(dialog).toBeVisible();
 await dialog.getByRole('combobox',{name:'Search workspace'}).fill('Ordering');
 await expect(dialog.getByRole('option').first()).toBeVisible();
 const results=await new AxeBuilder({page}).withTags(WCAG_TAGS).analyze();
 const blocking=results.violations
  .filter(item=>item.impact==='critical'||item.impact==='serious')
  .map(item=>({id:item.id,impact:item.impact,help:item.help,nodes:item.nodes.map(node=>node.target)}));
 expect(blocking).toEqual([]);
});

test('critical authenticated routes have no serious or critical WCAG violations on desktop',async({page})=>{
 test.setTimeout(90_000);
 await page.setViewportSize({width:1280,height:800});
 await login(page);
 for(const route of ['/','/tasks','/projects','/fte','/governance','/settings'])await audit(page,route);
});

test('critical mobile routes remain accessible and document-width safe at 320px',async({page})=>{
 test.setTimeout(90_000);
 await page.setViewportSize({width:320,height:800});
 await login(page);
 for(const route of ['/tasks','/projects','/fte','/governance','/settings','/kpi']){
  await audit(page,route);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),route+' overflows the document viewport').toBe(true);
 }
});

test('representative routes remain AA-clean across Thai/English and light/dark themes',async({page})=>{
 test.setTimeout(120_000);
 await page.setViewportSize({width:1024,height:768});
 await login(page);
 for(const language of ['th','en'] as const){
  for(const theme of ['light','dark'] as const){
   await page.evaluate(({language,theme})=>{localStorage.setItem('pm-language',language);localStorage.setItem('pm-theme',theme);},{language,theme});
   for(const route of ['/tasks','/settings','/kpi'])await audit(page,route);
  }
 }
});
