import {defineConfig} from '@playwright/test';
export default defineConfig({
 testDir:'../../e2e',testMatch:'planning-source-snapshot.diagnostic.ts',outputDir:'../../.data/planning-focus-qa-20261115/source-diagnostic-results',
 timeout:30000,workers:1,retries:0,reporter:'line',
 use:{browserName:'chromium',trace:'off',screenshot:'off',launchOptions:{executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'}},
 webServer:undefined
});
