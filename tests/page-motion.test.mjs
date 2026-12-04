import test from 'node:test';
import assert from 'node:assert/strict';
import { createPageMotion } from '../src/page-motion.js';

function fixture(native = true) {
  const commits = [], captures = [], entries = [];
  const document = {
    documentElement: { dataset: {} },
    defaultView: { getComputedStyle: () => ({ getPropertyValue: key => key === '--dur-slow' ? '250ms' : 'cubic-bezier(0.23, 1, 0.32, 1)' }) },
  };
  const main = { animate(keyframes, options) {
    const entry = { keyframes, options, cancelled: false, cancel() { this.cancelled = true; } };
    entries.push(entry);
    return entry;
  } };
  if (native) document.startViewTransition = update => {
    const ready = Promise.withResolvers(), done = Promise.withResolvers();
    const capture = { update, ready: ready.promise, finished: done.promise, finish: done.resolve,
      skipped: false, skipTransition() { this.skipped = true; ready.reject(Error('Skipped')); } };
    captures.push(capture);
    return capture;
  };
  const motion = createPageMotion({ document, commit: view => commits.push(view.route), flush: update => update(), getMain: () => main });
  return { document, motion, commits, captures, entries };
}

test('快速切页只有最后一次提交，旧截图结束不会清掉新转场', async () => {
  const f = fixture();
  f.motion.show({ route: 'health', motion: 'forward' }, true);
  f.motion.show({ route: 'growth', motion: 'back' }, true);
  assert.equal(f.captures[0].skipped, true);
  f.captures[0].update();
  f.captures[1].update();
  assert.deepEqual(f.commits, ['growth']);
  f.captures[0].finish();
  await Promise.resolve();
  assert.equal(f.document.documentElement.dataset.routeMotion, 'back');
  f.captures[1].finish();
  await Promise.resolve();
  assert.equal(f.document.documentElement.dataset.routeMotion, undefined);
});

test('即时导航取消在途动效，仍正确进入最后的页面', () => {
  const f = fixture();
  f.motion.show({ route: 'health', motion: 'forward' }, true);
  f.motion.show({ route: 'today' }, false);
  f.captures[0].update();
  assert.deepEqual(f.commits, ['today']);
  assert.equal(f.document.documentElement.dataset.routeMotion, undefined);
});

test('旧浏览器在内容提交后仅淡入，不移动触控位置，后续切换可取消', () => {
  const f = fixture(false);
  f.motion.show({ route: 'health', motion: 'forward' }, true);
  assert.deepEqual(f.commits, ['health']);
  assert.equal(f.entries.length, 0);
  f.motion.enter();
  assert.deepEqual(f.entries[0].keyframes, [{ opacity: .65 }, { opacity: 1 }]);
  assert.equal(f.entries[0].options.duration, 250);
  f.motion.show({ route: 'today' }, false);
  assert.equal(f.entries[0].cancelled, true);
  f.motion.enter();
  assert.equal(f.entries.length, 1);
});

test('截图不可用时仍提交导航，切到后台也不会丢失待提交页面', () => {
  const f = fixture();
  f.document.startViewTransition = () => { throw Error('Capture unavailable'); };
  f.motion.show({ route: 'health', motion: 'forward' }, true);
  assert.deepEqual(f.commits, ['health']);
  f.motion.enter();
  assert.equal(f.entries.length, 1);
  const background = fixture();
  background.motion.show({ route: 'me', motion: 'switch' }, true);
  background.motion.stop();
  background.captures[0].update();
  assert.deepEqual(background.commits, ['me']);
  assert.deepEqual(background.document.documentElement.dataset, {}, '取消后的延迟提交不留下截图阶段');
});

test('卸载后不再提交待处理的导航', () => {
  const f = fixture();
  f.motion.show({ route: 'health', motion: 'forward' }, true);
  f.motion.dispose();
  f.captures[0].update();
  assert.deepEqual(f.commits, []);
});
