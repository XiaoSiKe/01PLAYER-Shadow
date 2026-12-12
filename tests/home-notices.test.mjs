import assert from 'node:assert/strict';
import test from 'node:test';
import { homeNotices } from '../src/home-notices.js';

const now = Date.parse('2026-12-02T00:30:00Z');
const schedule = { now, zone: 'Asia/Shanghai', courses: [] };
const player = { id: 'me' };
const course = {
  id: 'c',
  title: '项目工作坊',
  location: '302 室',
  startsAt: '2026-12-02T01:00:00Z',
  endsAt: '2026-12-02T02:00:00Z',
};

test('访客、空日程和无效日程不产生首页通知', () => {
  assert.deepEqual(homeNotices({}, schedule), []);
  assert.deepEqual(homeNotices({ player }, schedule), []);
  assert.deepEqual(homeNotices({ player }, { ...schedule, courses: [{ ...course, startsAt: 'invalid' }] }), []);
  assert.deepEqual(homeNotices({ player }, { ...schedule, courses: [{ ...course, startsAt: '2026-12-02T00:00:00Z', endsAt: '2026-12-02T00:30:00Z' }] }), []);
});

test('只有开始时间距现在不超过 60 分钟的日程进入首页通知', () => {
  const later = { ...course, startsAt: '2026-12-02T01:30:01Z', endsAt: '2026-12-02T02:30:01Z' };
  assert.deepEqual(homeNotices({ player }, { ...schedule, courses: [later] }), []);

  const rows = homeNotices({ player }, { ...schedule, courses: [course] });
  assert.deepEqual(rows, [{
    key: 'schedule-c',
    title: '即将开始 · 项目工作坊',
    detail: '09:00–10:00 · 30 分钟后 · 302 室',
  }]);
});

test('正在进行的日程保留一条通知，其他模块状态不再进入通知栏', () => {
  const active = { ...course, startsAt: '2026-12-02T00:00:00Z', endsAt: '2026-12-02T01:00:00Z' };
  const state = {
    player: { ...player, preferences: { noticeFocus: 'health' } },
    taskSummary: { importantOverdueCount: 3, todayCount: 5 },
    attention: { funds: { availableCents: 100 }, health: { value: 20 } },
    health: { records: [{ kind: 'workout', title: '跑步' }] },
    whoopNotice: { text: '恢复记录已同步' },
    domains: { goals: [{ title: '完成观察手册', nextStep: '写下第一篇笔记' }] },
  };
  assert.deepEqual(homeNotices(state, { ...schedule, courses: [] }), []);
  assert.deepEqual(homeNotices(state, { ...schedule, courses: [active] }), [{
    key: 'schedule-c',
    title: '正在进行 · 项目工作坊',
    detail: '08:00–09:00 · 302 室',
  }]);
});
