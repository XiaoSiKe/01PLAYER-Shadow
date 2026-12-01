// Stable page-state checks replace the removed top-bar account control.
// These attributes expose the same React session state on every route.
export function waitForPlayer(page, name) {
  return page.waitForFunction(expected => document.querySelector('.app')?.dataset.sessionName === expected, name);
}

export function waitForSession(page, state) {
  return page.waitForFunction(expected => document.querySelector('.app')?.dataset.sessionState === expected, state);
}

// 今日概览 is an action in the 日程 panel on both mobile and desktop.
export async function openOverview(page) {
  await page.getByRole('tab', { name: '日程', exact: true }).click();
  await page.getByRole('tabpanel', { name: '日程', exact: true })
    .getByRole('button', { name: '今日概览', exact: true }).click();
}
