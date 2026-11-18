import {test as base,expect} from '@playwright/test';
export type {Page} from '@playwright/test';export {expect};
export const test=base.extend({context:async({context,baseURL},use)=>{
 if(!baseURL)throw Error('An isolated loopback demo baseURL is required.');
 const origin=new URL(baseURL);if(origin.protocol!=='http:'||!['localhost','127.0.0.1','[::1]'].includes(origin.hostname)||origin.username||origin.password)throw Error('An isolated loopback demo baseURL is required.');
 await context.route('**/*',route=>new URL(route.request().url()).origin===origin.origin?route.continue():route.abort());
 await use(context);
}});
