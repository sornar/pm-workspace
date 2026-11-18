import {stat} from 'node:fs/promises';
import {chromium} from '@playwright/test';
import {preparePrebuiltBrowserRoot} from '../tests/support/prebuilt-browser-integrity.ts';

const chromiumPath=process.env.PM_TEST_CHROMIUM_EXECUTABLE??chromium.executablePath();
if(/[\r\n]/.test(chromiumPath)||!(await stat(chromiumPath)).isFile())throw Error('Installed Chromium is required.');
const build=await preparePrebuiltBrowserRoot();
if(/[\r\n]/.test(build.root))throw Error('Invalid browser fixture path.');
// This stdout is consumed by GITHUB_ENV after the CI build finishes.
console.log('PM_SYNTHETIC_BUILT_ROOT='+build.root);
console.log('PM_TEST_CHROMIUM_EXECUTABLE='+chromiumPath);
