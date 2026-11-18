import {test,expect} from '@playwright/test';

test('older task drafts require an explicit recovery decision',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'Create task',exact:true}).first().click();
 const editor=page.getByRole('dialog',{name:'Create a task',exact:true});const title=editor.locator('input[maxlength="180"]');
 await expect(title).toBeFocused();await title.fill('Older draft to preserve');
 const savedKey=()=>page.evaluate(()=>Object.keys(sessionStorage).find(key=>key.startsWith('pm-owned-draft:v2:')&&key.includes(':task:')));
 await expect.poll(savedKey).toBeTruthy();
 const key=await savedKey();
 expect(key).toBeDefined();
 await page.evaluate(key=>{
  const saved=JSON.parse(sessionStorage.getItem(key)!);
  saved.payload.version=-1;
  sessionStorage.setItem(key,JSON.stringify(saved));
 },key!);
 page.once('dialog',d=>d.accept());await page.reload();await page.getByRole('button',{name:'Create task',exact:true}).first().click();
 await expect(editor.getByText(/A saved draft belongs/)).toBeVisible();await expect(title).toBeDisabled();
 await editor.getByRole('button',{name:'Cancel',exact:true}).click();await page.getByRole('button',{name:'Create task',exact:true}).first().click();
 await expect(editor.getByText('Older draft to preserve',{exact:true})).toBeVisible();
 await editor.getByRole('button',{name:'Use draft for editing'}).click();await expect(title).toHaveValue('Older draft to preserve');await expect(title).toBeEnabled();
 await editor.getByRole('button',{name:'Cancel',exact:true}).click();await editor.getByRole('button',{name:'Discard changes',exact:true}).click();
 for(const width of [1440,820,390]){
  await page.setViewportSize({width,height:960});await page.goto('/tasks');
  await expect(page.locator('.result-count')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
  await page.screenshot({path:`.data/polish-${width}.png`,fullPage:true});
 }
});
