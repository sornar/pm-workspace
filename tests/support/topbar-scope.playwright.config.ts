import {defineConfig} from '@playwright/test';
export default defineConfig({
 testDir:'../../e2e',testMatch:'topbar-scope-component.spec.ts',outputDir:'../../.data/topbar-scope-qa-20261115/results',
 timeout:30000,workers:1,retries:0,reporter:'line',
 use:{browserName:'chromium',serviceWorkers:'block',trace:'off',screenshot:'off',
  launchOptions:{executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',
   args:['--disable-background-networking','--disable-component-update','--disable-sync','--metrics-recording-only','--no-first-run']}},
 webServer:undefined
});
