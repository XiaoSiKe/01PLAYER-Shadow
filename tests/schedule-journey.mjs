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
    const week = page.getByRole('region', { name: '每周课程' });
    const button = (name, scope = week) => scope.getByRole('button', { name, exact: true });
    const first = mondayOf(new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(Date.now()));
    const events = Array.from({ length: 5 }, (_, i) => {
      const date = adjacentDay(first, i).replaceAll('-', '');
      return ['BEGIN:VEVENT', 'UID:term-' + i, 'SUMMARY:学期课 ' + (i + 1),
        'DTSTART:' + date + 'T003000', 'DTEND:' + date + 'T013000',
        'LOCATION:原教室', 'RRULE:FREQ=WEEKLY;COUNT=16', 'END:VEVENT'];
    });
    const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flat(), 'END:VCALENDAR'].join('\r\n');
    await page.getByText('导入 ICS 课表', { exact: true }).click();
    await page.getByLabel('ICS 课表文件').setInputFiles({ name: '本学期.ics', mimeType: 'text/calendar', buffer: Buffer.from(ics) });
    await button('预览文件', page).click();
    await page.getByText('预览 · 80 节课').waitFor();
    await button('确认导入', page).click();
    await week.getByRole('button', { name: /学期课 5/ }).waitFor();

    assert.match(await week.getByRole('button', { name: /学期课 1/ }).innerText(), /00:30 – 01:30/);
    for (let i = 0; i < 16; i++) {
      if (i > 0) await button('下周').click();
      const monday = adjacentDay(first, i * 7);
      await page.waitForFunction(expectedMonday => {
        const section = document.querySelector('.course-week');
        return section.querySelector('h3 time')?.dateTime === expectedMonday &&
          section.querySelectorAll('.course-week-day button.row').length === 5;
      }, monday);
    }
    await week.getByRole('button', { name: /学期课 5/ }).click();
    const form = page.getByRole('dialog');
    await form.getByLabel('教室 / 地点').fill('期末评图室');
    await form.getByLabel('预计路程（分钟）').fill('20');
    await button('保存', form).click();
    await week.getByRole('button', { name: /学期课 5.*期末评图室/ }).waitFor();
    await button('上周').click();
    await week.getByRole('button', { name: /学期课 5.*原教室/ }).waitFor();
    await button('下周').click();
    await week.getByRole('button', { name: /学期课 5.*期末评图室/ }).click();
    assert.equal(await form.getByLabel('预计路程（分钟）').inputValue(), '20');
    await form.getByLabel('教室 / 地点').fill('');
    await form.getByLabel('预计路程（分钟）').fill('');
    await button('保存', form).click();
    await form.waitFor({ state:'hidden' });
    await week.getByRole('button', {name:/学期课 5/}).click();
    assert.equal(await form.getByLabel('教室 / 地点').inputValue(), '');
    assert.equal(await form.getByLabel('预计路程（分钟）').inputValue(), '');
    await button('关闭', form).click();
    await button('回到本周').click();
    await week.locator('h3 time[datetime="' + first + '"]').waitFor();
    assert.equal(await button('回到本周').isDisabled(), true);
  } finally {
    await context.close();
  }
}
