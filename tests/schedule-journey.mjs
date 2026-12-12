import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { devices } from 'playwright-core';
import { adjacentDay, mondayOf } from '../shared/calendar-week.js';

export async function semesterJourney(browser, address, register) {
  const zone = 'Asia/Shanghai';
  const context = await browser.newContext({ ...devices['iPhone 13'], locale: 'zh-CN', timezoneId: 'America/Los_Angeles' });
  try {
    await register(context, address, '学期课表玩家', 'semester@01player.test');
    const origin = new URL(address).origin;
    const profile = await context.request.post(origin + '/api/player/v1/profile/save', {
      headers: { Origin: origin, 'X-Player-Request': '1', 'Idempotency-Key': randomUUID() },
      data: { timezone: zone },
    });
    assert.ok(profile.ok(), await profile.text());
    const page = await context.newPage();
    await page.goto(address + '#schedule');
    const button = name => page.getByRole('button', { name, exact: true });
    const first = mondayOf(new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(Date.now()));
    const events = Array.from({ length: 5 }, (_, i) => {
      const date = adjacentDay(first, i).replaceAll('-', '');
      return ['BEGIN:VEVENT', 'UID:term-' + i, 'SUMMARY:学期课 ' + (i + 1),
        'DTSTART:' + date + 'T003000', 'DTEND:' + date + 'T013000',
        'LOCATION:原教室', 'RRULE:FREQ=WEEKLY;COUNT=16', 'END:VEVENT'];
    });
    const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flat(), 'END:VCALENDAR'].join('\r\n');
    for (const route of ['#tasks?view=timetable', '#schedule']) {
      await page.goto(address + route);
      await page.getByRole('group',{name:'课表导入方式'}).waitFor();
      assert.equal(await page.getByText('每周计划',{exact:true}).count(),0);
      assert.equal(await button('预览文件').count(),0);
    }
    await page.goto(address + '#tasks');
    const views = page.getByRole('navigation',{name:'日程待办视图'});
    await views.waitFor();
    assert.deepEqual(await views.getByRole('button').allTextContents(),['日程','待办']);
    const add = button('新建日程');
    await add.click();
    const editor = page.getByRole('dialog',{name:'新建日程'});
    await editor.waitFor();
    assert.equal(await page.getByRole('group',{name:'添加内容'}).count(),0);
    await page.keyboard.press('Escape');
    await editor.waitFor({state:'hidden'});
    assert.equal(await add.evaluate(node=>node===document.activeElement),true);
    await page.locator('header .shadow-return').click();
    await page.getByRole('navigation',{name:'一级导航'}).getByRole('button',{name:'互联',exact:true}).click();
    await page.getByRole('group',{name:'零一互联分类'}).getByRole('button',{name:'学习',exact:true}).click();
    await page.getByRole('button',{name:/校园课表.*ICS/}).click();
    await page.waitForURL(/#schedule$/);
    await page.getByRole('group',{name:'课表导入方式'}).waitFor();
    assert.deepEqual(await page.getByRole('group',{name:'课表导入方式'}).getByRole('button').allTextContents(),
      ['选择 ICS 文件','订阅链接']);
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button('选择 ICS 文件').click()]);
    await picker.setFiles({ name: '本学期.ics', mimeType: 'text/calendar', buffer: Buffer.from(ics) });
    await button('预览文件').click();
    await page.getByText('预览 · 80 节课').waitFor();
    const [imported] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/domains/course.import')),
      button('确认导入').click(),
    ]);
    assert.equal(imported.ok(),true);
    assert.equal((await imported.json()).count,80);
    await page.getByRole('group',{name:'课表导入方式'}).waitFor();
    assert.equal(await page.locator('.toast,.player-notices').count(),0,'导入完成不显示浮层提示');
    const finalMonday = adjacentDay(first, 15 * 7);
    const response = await context.request.get(origin + '/api/player/v1/courses/week?date=' + finalMonday);
    assert.ok(response.ok());
    const {courses} = await response.json();
    assert.equal(courses.length,5);
    assert.equal(courses[0].localDate,finalMonday);
    assert.equal(courses[0].location,'原教室');
  } finally {
    await context.close();
  }
}
