import {test,expect,type Page} from '@playwright/test';

// Model the provider's fixed render width; no Google account or credential is used.
async function googleButton(page:Page,scriptReady:Promise<void>=Promise.resolve()){
 await page.route('**/api/bootstrap',route=>route.fulfill({status:401,json:{error:{code:'UNAUTHENTICATED',message:'Sign in'}}}));
 await page.route('**/api/auth/status',route=>route.fulfill({status:401,json:{error:{code:'UNAUTHENTICATED',message:'Sign in'}}}));
 await page.route('**/api/auth/config',route=>route.fulfill({json:{mode:'google',clientId:'layout-test-client',nonce:'layout-test-nonce'}}));
 await page.route('https://accounts.google.com/gsi/client',async route=>{
  await scriptReady;
  await route.fulfill({contentType:'application/javascript',body:`
   window.gisInitializations=0;
   window.google={accounts:{id:{
    initialize(){window.gisInitializations++},
    renderButton(element,options){
     const button=document.createElement('button');button.type='button';
     button.textContent=options.text==='signup_with'?'Sign up with Google':'Sign in with Google';
     button.style.width=options.width+'px';button.style.whiteSpace='nowrap';
     element.appendChild(button);
    },
    disableAutoSelect(){}
   }}};
  `});
 });
}

async function fitsViewport(page:Page){
 const button=page.getByRole('button',{name:'Sign in with Google',exact:true});
 await expect(button).toBeVisible();
 await expect.poll(()=>page.locator('.google-button').evaluate(element=>{
  const current=element.querySelector('button');if(!current)return false;
  const control=current.getBoundingClientRect(),host=element.getBoundingClientRect(),card=document.querySelector('.login-card')!.getBoundingClientRect();
  return control.width>0&&control.left>=host.left-1&&control.right<=host.right+1&&card.left>=0&&card.right<=innerWidth;
 })).toBe(true);
 if(page.viewportSize()!.width<768)expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
}

const initializationCount=(page:Page)=>page.evaluate(()=>(window as Window&{gisInitializations:number}).gisInitializations);

test('Google login stays inside the card through repeated desktop/mobile resizes',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await googleButton(page);await page.goto('/');await fitsViewport(page);
 const initialized=await initializationCount(page);
 for(const width of [390,320,768,1440,390,1440,320,1440]){
  await page.setViewportSize({width,height:800});await fitsViewport(page);
  if(width===1440)await expect.poll(()=>page.getByRole('button',{name:'Sign in with Google',exact:true}).evaluate(element=>element.getBoundingClientRect().width)).toBe(340);
 }
 expect(await initializationCount(page)).toBe(initialized);
 expect(errors).toEqual([]);
});

for(const width of [320,390])test(`Google login loaded directly at ${width}px grows and shrinks correctly`,async({page})=>{
 await page.setViewportSize({width,height:800});await googleButton(page);await page.goto('/');await fitsViewport(page);
 await page.setViewportSize({width:1440,height:960});
 await expect.poll(()=>page.getByRole('button',{name:'Sign in with Google',exact:true}).evaluate(element=>element.getBoundingClientRect().width)).toBe(340);
 await page.setViewportSize({width,height:800});await fitsViewport(page);
});

test('late Google script and rapid resizes use the latest available width',async({page})=>{
 let release!:()=>void;const scriptReady=new Promise<void>(resolve=>{release=resolve;});
 await googleButton(page,scriptReady);
 try{
  await page.goto('/',{waitUntil:'domcontentloaded'});
  await expect(page.getByRole('status').filter({hasText:'กำลังโหลด Google…'})).toBeVisible();
  for(const width of [390,768,320])await page.setViewportSize({width,height:800});
 }finally{release();}
 await fitsViewport(page);
 const initialized=await initializationCount(page);
 for(const width of [1440,390,1440,320])await page.setViewportSize({width,height:800});
 await fitsViewport(page);
 expect(await initializationCount(page)).toBe(initialized);
});
