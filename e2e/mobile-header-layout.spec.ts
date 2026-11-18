import {expect, test} from '@playwright/test';

test('mobile header controls remain reachable in Thai and English', async ({page}) => {
 test.setTimeout(120_000);
 await page.route('**/*', async route => {
  const url = new URL(route.request().url());
  if (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]') {
   await route.continue();
  } else {
   await route.abort();
  }
 });

 await page.setViewportSize({width: 390, height: 800});
 await page.goto('/');
 await page.getByRole('button', {name: /Pakkad · Demo PM/}).click();
 const header = page.locator('header.topbar');
 await expect(header).toBeVisible();

 for (const language of [
  {button: 'ภาษาไทย', search: 'ค้นหาในพื้นที่ทำงาน', notifications: 'การแจ้งเตือน'},
  {button: 'English', search: 'Search workspace', notifications: 'Notifications'},
 ]) {
  const languageButton = header.getByRole('button', {name: language.button, exact: true});
  await languageButton.click();
  await expect(languageButton).toHaveAttribute('aria-pressed', 'true');
  await expect(header.getByRole('button', {name: language.search, exact: true})).toBeVisible();
  await expect(header.getByRole('button', {name: language.notifications, exact: true})).toBeVisible();

  for (const width of [280, 320, 360, 390]) {
   await page.setViewportSize({width, height: 800});
   const geometry = await header.evaluate(element => {
    const root = document.documentElement;
    const buttons = Array.from(element.querySelectorAll('button')).map(button => {
     const rect = button.getBoundingClientRect();
     return {name: button.getAttribute('aria-label'), left: rect.left, right: rect.right,
      top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height};
    });
    return {clientWidth: root.clientWidth, scrollWidth: root.scrollWidth, buttons};
   });

   const context = `${language.button} at ${width}px`;
   expect(geometry.scrollWidth, `${context}: document overflow`).toBeLessThanOrEqual(geometry.clientWidth);
   expect(geometry.buttons.length, `${context}: header buttons`).toBeGreaterThanOrEqual(6);
   for (const button of geometry.buttons) {
    expect(button.width, `${context}: ${button.name} width`).toBeGreaterThanOrEqual(44);
    expect(button.height, `${context}: ${button.name} height`).toBeGreaterThanOrEqual(44);
    expect(button.left, `${context}: ${button.name} left edge`).toBeGreaterThanOrEqual(0);
    expect(button.right, `${context}: ${button.name} right edge`).toBeLessThanOrEqual(geometry.clientWidth);
   }
   for (let first = 0; first < geometry.buttons.length; first++) {
    for (let second = first + 1; second < geometry.buttons.length; second++) {
     const a = geometry.buttons[first], b = geometry.buttons[second];
     const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
     const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
     expect(overlapX > 0.5 && overlapY > 0.5, `${context}: ${a.name} overlaps ${b.name}`).toBe(false);
    }
   }
  }

  await page.setViewportSize({width: 320, height: 800});
  const search = header.getByRole('button', {name: language.search, exact: true});
  await search.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', {name: language.search, exact: true});
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(search).toBeFocused();
 }
});
