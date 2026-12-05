import assert from 'node:assert/strict';
import test from 'node:test';
import { homeNotices } from '../src/home-notices.js';

const now = Date.parse('2026-12-02T00:30:00Z');
const day = '2026-12-01';
const schedule = { now, zone: 'America/Los_Angeles', courses: [] };
const player = { id: 'me' };
const funds = { recordedAt: '2026-11-26T19:00:00Z', availableCents: 6000, dailyCents: 3000 };
const goal = { id: 'a', title: '完成观察手册', nextStep: '写下第一篇街区笔记', status: 'active' };
const course = { id: 'c', title: '工作坊', location: '302 室', startsAt: '2026-12-02T01:00:00Z', endsAt: '2026-12-02T02:00:00Z' };

test('首页通知只返回信息文本，各模块按偏好稳定前置', () => {
  const state = {
    player, taskSummary: { today: day, importantOverdueCount: 1, todayCount: 1 },
    attention: { funds, health: { at: day, value: 24 } },
    health: { records: [{ kind: 'workout', title: '跑步', endedAt: '2026-12-02T00:10:00Z' }] },
    whoopNotice: { day, category: 'recovery', text: '恢复记录已同步' },
    domains: { goals: [{ ...goal, status: 'paused' }, goal] },
  };
  const withCourse = { ...schedule, courses: [course] };
  const preferred = {
    balanced: [], health: ['health', 'workout', 'whoop-recovery'], tasks: ['overdue'],
    funds: ['funds'], schedule: ['course-c'], goals: ['goal-a'],
  };
  const defaults = ['health', 'overdue', 'funds', 'workout', 'whoop-recovery', 'course-c', 'goal-a'];
  for (const [noticeFocus, first] of Object.entries(preferred)) {
    const rows = homeNotices({ ...state, player: { ...player, preferences: { noticeFocus } } }, withCourse);
    assert.deepEqual(rows.map(row => row.key), [...first, ...defaults.filter(key => !first.includes(key))]);
    assert.ok(rows.every(row => Object.keys(row).sort().join(',') === 'detail,key,title'));
    assert.equal(rows.find(row => row.key === 'health').detail, '最近记录 ' + day);
    assert.equal(rows.find(row => row.key === 'funds').title, '生活费约够 2 天');
    assert.equal(rows.find(row => row.key === 'goal-a').title, '主线下一步 · 写下第一篇街区笔记');
  }
});

test('正常状态只在对应关注模块显示；用本人当地日期筛去过期、未来及缺失记录', () => {
  const state = {
    player, supplyReport: { ...funds, availableCents: 45000 },
    taskSummary: { today: day, todayCount: 1, preview: [{ title: '整理笔记' }] },
    domains: { goals: [{ ...goal, nextStep: '' }] },
    health: { states: [{ metric: 'life', source: 'self', at: day, value: 82 }] },
  };
  const laterClass = { ...schedule, courses: [{ ...course, startsAt: '2026-12-02T03:00:00Z', endsAt: '2026-12-02T04:00:00Z' }] };
  function titles(focus, overrides = {}) {
    const selected = { ...state, ...overrides, player: { ...player, preferences: { noticeFocus: focus } } };
    return homeNotices(selected, laterClass).map(row => row.title);
  }
  assert.deepEqual(titles('balanced'), []);
  assert.deepEqual(titles('unknown'), []);
  assert.deepEqual(titles('funds'), ['生活费约够 15 天']);
  assert.deepEqual(titles('tasks'), ['今天还有 1 项计划']);
  assert.deepEqual(titles('schedule'), ['下一节课 · 工作坊']);
  assert.deepEqual(titles('health'), ['今日健康自评 · 82 / 100']);
  assert.deepEqual(titles('goals'), ['当前主线 · 完成观察手册']);
  for (const recordedAt of ['2026-11-25T01:00:00Z', '2026-12-02T00:30:01Z']) {
    assert.deepEqual(titles('funds', { supplyReport: { ...funds, recordedAt } }), []);
  }
  assert.deepEqual(titles('tasks', { taskSummary: { today: '2026-12-02', todayCount: 5 } }), []);
  assert.deepEqual(titles('health', { health: { states: [{ metric: 'life', source: 'self', at: '2026-12-02', value: 82 }] } }), []);
});

test('夜间空档案与访客没有个人提醒候选，作息提示依据已登记的个人就寝时间', () => {
  const late = { now: Date.parse('2026-12-01T23:45:00Z'), zone: 'UTC', courses: [] };
  assert.deepEqual(homeNotices({ player }, late), []);
  assert.deepEqual(homeNotices({ attention: { funds }, domains: { goals: [goal] } }, late), []);
  const rest = restTime => homeNotices({ player: { ...player, preferences: { restTime } } }, late);
  assert.deepEqual(rest('24:00'), []);
  assert.deepEqual(rest('00:00').map(row => row.title), ['快到你设定的就寝时间了']);
});
