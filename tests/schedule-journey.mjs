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
      await button('导入课表').waitFor();
      assert.equal(await page.getByText('每周计划',{exact:true}).count(),0);
      assert.equal(await button('预览文件').count(),0);
    }
    await button('导入课表').click();
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button('选择 ICS 文件').click()]);
    await picker.setFiles({ name: '本学期.ics', mimeType: 'text/calendar', buffer: Buffer.from(ics) });
    await button('预览文件').click();
    await page.getByText('预览 · 80 节课').waitFor();
    await button('确认导入').click();
    await page.getByText('课表已导入，共 80 节课。',{exact:true}).waitFor();
    await button('导入课表').waitFor();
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
