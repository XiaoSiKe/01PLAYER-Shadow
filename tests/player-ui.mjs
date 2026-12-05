// Stable page-state checks replace the removed top-bar account control.
// These attributes expose the same React session state on every route.
export function waitForPlayer(page, name) {
  return page.waitForFunction(expected => document.querySelector('.app')?.dataset.sessionName === expected, name);
}

export function waitForSession(page, state) {
  return page.waitForFunction(expected => document.querySelector('.app')?.dataset.sessionState === expected, state);
}

export async function openNewPlan(page) {
  if (await page.locator('.app').getAttribute('data-page') === 'tasks') {
    await page.getByRole('banner').getByRole('button',{name:'添加计划',exact:true}).click();
    await page.getByRole('group',{name:'添加内容'}).getByRole('button',{name:'新建计划',exact:true}).click();
  } else {
    await page.getByRole('button',{name:'新建计划',exact:true}).click();
  }
}

// Mobile no longer advertises the overview. Exercise its retained legacy route
// directly for record/check-in regressions; desktop still uses the visible entry.
export async function openOverview(page) {
  if (await page.evaluate(() => matchMedia('(max-width: 699px)').matches)) {
    await page.evaluate(() => { location.hash = 'overview'; });
    await page.getByRole('heading', { name: '今日概览', exact: true }).waitFor();
    return;
  }
  await page.getByRole('region', {name:'计划',exact:true})
    .getByRole('button', { name: '今日概览', exact: true }).click();
}

export async function openSettings(page) {
  const app = page.locator('.app[data-page]');
  await app.waitFor();
  if (await app.getAttribute('data-page') === 'tasks') {
    await page.locator('header .shadow-return').click();
    await page.locator('.app[data-page=today]').waitFor();
  }
  if (await app.getAttribute('data-page') === 'today') {
    await page.getByRole('navigation',{name:'一级导航'}).getByRole('button',{name:'我的',exact:true}).click();
  }
  await page.getByRole('banner').getByRole('button',{name:'设置',exact:true}).click();
}
