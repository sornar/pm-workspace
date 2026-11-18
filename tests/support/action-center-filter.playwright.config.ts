import {defineConfig} from '@playwright/test';
export default defineConfig({
 testDir:'../../e2e',testMatch:['action-center-filter-component.spec.ts','action-center-retry-component.spec.ts'],outputDir:'../../.data/action-center-filter-qa-20261115/results',
 timeout:30000,workers:1,retries:0,reporter:'line',
 use:{browserName:'chromium',serviceWorkers:'block',trace:'off',screenshot:'off',launchOptions:{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'}},
 webServer:undefined
});
