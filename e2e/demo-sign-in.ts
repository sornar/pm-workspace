import {expect, type Page} from '@playwright/test';

export async function signInDemo(page: Page, name: RegExp): Promise<void> {
  const origin = new URL(page.url()).origin;
  const [login] = await Promise.all([
    page.waitForResponse(response => response.url() === origin + '/api/auth/demo' && response.request().method() === 'POST'),
    page.getByRole('button', {name}).click(),
  ]);
  expect(login.status(), 'demo sign-in response').toBe(200);
  await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
}
