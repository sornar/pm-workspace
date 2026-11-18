import {expect,type FrameLocator,type Page} from '@playwright/test';

export async function expectUnconfirmedKpiOutcome(view:Page|FrameLocator){
 const status=view.locator('#kpiRecoveryStatus');
 await expect(status).toContainText('The outcome is not confirmed.');
 await expect(view.locator('#addKpiBtn')).toBeDisabled();
}
