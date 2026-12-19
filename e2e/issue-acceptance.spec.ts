import {test,expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {uploadWorker} from '../server/issue-storage';

test('scoped issue dashboard and release history are accessible in Thai and English on narrow and wide screens',async({page})=>{
 test.setTimeout(120000);
 await page.goto('/issues');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.locator('.il-segments')).toBeVisible();
 for(const [width,language,theme] of [[1366,'en','light'],[360,'th','dark']] as const){
  await page.setViewportSize({width,height:840});
  await page.evaluate(({language,theme})=>{
   localStorage.setItem('pm-language',language);
   localStorage.setItem('pm-theme',theme);
  },{language,theme});
  for(const route of ['/issues?view=dashboard','/changelog']){
   await page.goto(route);
   await expect(page.locator(route==='/changelog'?'.change-tools':'.il-segments')).toBeVisible();
   await expect(page.getByRole('heading',{level:1})).toHaveCount(1);
   await expect(page.locator('html')).toHaveAttribute('lang',language);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
   const result=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22a','wcag22aa']).analyze();
   const blocking=result.violations.filter(v=>v.impact==='critical'||v.impact==='serious')
     .map(v=>[v.id,...v.nodes.slice(0,4).map(n=>n.target)]);
   expect.soft(blocking,route+' '+language+' '+theme).toEqual([]);
  }
 }
});

test('only the private upload worker can PUT a file to the authorized storage origin',async({page,context})=>{
 const origin='https://fixture.supabase.co';
 const worker=uploadWorker({origin,budget:5000000,check:async()=>true,read:async()=>Buffer.alloc(0),upload:async()=>'',download:async()=>''});
 await context.route('**/api/issues/upload-worker.js',route=>route.fulfill({
  contentType:'application/javascript',headers:{'content-security-policy':worker.policy},body:worker.script
 }));
 const calls:string[]=[];
 await context.route('https://*.supabase.co/**',route=>{
  const req=route.request();
  if(req.method()!=='OPTIONS')calls.push([req.method(),new URL(req.url()).origin,req.headers()['cookie']??'',req.headers()['referer']??''].join('|'));
  return route.fulfill({status:200,body:'{}',headers:{'access-control-allow-origin':'*','access-control-allow-methods':'PUT','access-control-allow-headers':'content-type,x-upsert'}});
 });
 await page.goto('/issues');
 const put=(url:string)=>page.evaluate(url=>new Promise<boolean>((resolve,reject)=>{
  const worker=new Worker('/api/issues/upload-worker.js');
  worker.onerror=()=>reject(Error('Worker unavailable'));
  worker.onmessage=event=>{worker.terminate();resolve(event.data);};
  worker.postMessage({file:new File(['sample'],'sample.pdf',{type:'application/pdf'}),url});
 }),url);
 const path='/storage/v1/object/upload/sign/issue-files/example.pdf?token=fixture';
 expect(await put('https://other.supabase.co'+path)).toBe(false);
 expect(await put(origin+path.replace('issue-files','other-bucket'))).toBe(false);
 expect(await put(origin+path)).toBe(true);
 expect(calls).toEqual(['PUT|'+origin+'||']);
});

test('the focused report description accepts pasted screenshots and allows removal before submission',async({page})=>{
 // Isolated picker exercise. No real cloud binding, upload token or network write.
 await page.route('**/api/issues',async route=>{
  const response=await route.fetch();
  if(response.status()!==200)return route.fulfill({response});
  await route.fulfill({response,json:{...await response.json(),fileStorage:{enabled:true}}});
 });
 await page.goto('/issues');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'English',exact:true}).click();
 await page.getByRole('button',{name:'Report issue',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Report issue'});
 const area=dialog.getByLabel('Description *',{exact:true});
 await area.focus();
 await area.evaluate(async element=>{
  const canvas=document.createElement('canvas');
  canvas.width=64;canvas.height=64;
  const image=await new Promise<Blob>(resolve=>canvas.toBlob(blob=>resolve(blob!),'image/png'));
  const transfer=new DataTransfer();
  transfer.items.add(new File([image],'example.png',{type:'image/png'}));
  element.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}));
 });
 await expect(dialog.getByRole('button',{name:'Remove example.webp'})).toBeVisible();
 await dialog.getByRole('button',{name:'Remove example.webp'}).click();
 await expect(dialog.locator('.issue-file-row')).toHaveCount(0);
 await expect(dialog.getByRole('button',{name:'Submit report'})).toBeEnabled();
});
