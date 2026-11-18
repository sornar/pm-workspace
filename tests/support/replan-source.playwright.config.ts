import {defineConfig} from '@playwright/test';
export default defineConfig({
 testDir:'../../e2e',testMatch:'replan-source-component.spec.ts',outputDir:'../../.data/replan-source-qa-20261116/results',
 timeout:30000,workers:1,retries:0,reporter:'line',
 use:{browserName:'chromium',trace:'off',screenshot:'off',launchOptions:{executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'}},
 webServer:undefined
});
