import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { command, ensurePlayer, openStore } from '../server/db.mjs';
import { domainAction } from '../server/domains.mjs';
import { checkSocialText, safeSocialField, safeSocialName } from '../server/social-moderation.mjs';

test('生活文字、表情和课程可分享；违反社区规则的表达及其常见变体在服务端拒绝', () => {
  for (const text of [
    '今天政治课换到教学楼了，晚点去跑步。', '今天上政治课，教室是302。', '学的是国际政治，最近在准备期末考试。',
    '思政课和法学导论调到了周三。', '我在上比较政治学这门课。', '约了同学去国家图书馆复习。', '在微信读书里标了三段笔记。', '明天去参加班委竞选。', '药学实验室的第一周', '反诈讲座教我们辨别刷单骗局。', '同学们参加了预防网络赌博的普法活动。',
    '校医院志愿服务结束，一起做了禁毒宣传。', '和室友打赌今天谁先到操场，天气预报说会下雨。',
    '海报设计课结课了，留念。', '今晚社团在学校东门集合，想来的同学评论就好。',
    '这个学期学计量经济学。', 'See you at the library! ☕', '🏃‍♀️',
  ]) assert.doesNotThrow(() => checkSocialText(text), text);
  for (const text of [
    '欢迎咨询，微信：campus_123', '这单返利很多，点击链接领券', '日赚300，扫码进群私聊。', '关注公众号领券下单', '招代理，免费领红包', '今天听了反诈骗讲座，免费领红包请私聊', '高薪刷​单', '加 ＶＸ：campus888', 'https://t.me/sample', '限時優惠，私訊我',
    '成人视频资源', '成人直播福利', '小黄·片', '在线赌 博', '體育博彩', '今夜等你在线下注',
    '出售冰毒', '大麻现货', '今晚一起吸毒', '时政热评', '谈谈政治局势', '为某政党进行政治动员',
    '如何看待这次美国大选？', '欢迎讨论法国议会选举', '聊聊今年的全民公投', '谈谈最近的国际局势。', '你怎么看这次政府政策？', '请大家支持某国政府', '打倒政府', '大家来讨论国际政治', '⁣', 'abc\u202E',
  ]) assert.throws(() => checkSocialText(text), { status: 422 }, text);
  assert.equal(safeSocialField('有货私聊，限时优惠'), '');
  assert.equal(safeSocialName('成人直播'), '玩家');
  assert.equal(safeSocialName('春风'), '春风');
});

test('两个频道的动态和评论共用预审；重复、短期频次、撤回后重发及重试按账号区分', t => {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const id of ['a', 'b', 'c']) ensurePlayer(db, id);
  const act = (owner, action, body, key = randomUUID()) =>
    command(db, owner, key, { action, body }, () => domainAction(db, owner, action, body));
  const post = (owner, audience, text, key) => act(owner, 'square.publish', { audience, text }, key);
  const reply = (owner, id, text, key) => act(owner, 'square.comment', { id, text }, key);
  const first = post('a', 'friends', '去图书馆。', 'same');
  assert.equal(post('a', 'friends', '去图书馆。', 'same').id, first.id);
  assert.throws(() => post('a', 'square', '去 图书馆！'), { status: 429 });
  act('a', 'square.withdraw', { id: first.id });
  assert.throws(() => post('a', 'friends', '去图书馆！'), { status: 429 });
  for (const audience of ['square', 'friends']) {
    assert.throws(() => post('a', audience, '低价代考'), { status: 422 });
    const item = post('a', audience, '操场散步' + audience);
    assert.throws(() => reply('a', item.id, '下注稳赚返利'), { status: 422 });
  }
  assert.throws(() => post('a', 'square', '夜跑结束'), { status: 429 });
  const target = post('b', 'square', '去图书馆！').id;
  const another = post('b', 'square', '晨跑').id;
  const said = reply('c', target, '好棒！', 'comment-retry');
  assert.equal(reply('c', target, '好棒！', 'comment-retry').id, said.id);
  assert.throws(() => reply('c', target, '好棒'), { status: 429 });
  reply('c', another, '好棒！');
  const copied = '今天的晨读已经顺利完成明天再接再厉';
  reply('c', target, copied);
  assert.throws(() => reply('c', another, copied), { status: 429 });
  for (let i = 0; i < 5; i++) reply('c', another, '读书记录' + i);
  assert.throws(() => reply('c', another, '晚霞真好看'), { status: 429 });
  assert.equal(db.prepare('SELECT count(*) AS n FROM square_comments').get().n, 8);
  db.prepare('UPDATE social_submission_log SET stamp=stamp-600001').run();
  post('a', 'friends', '去图书馆！');
  reply('c', another, '好棒！');
  assert.equal(db.prepare('SELECT count(*) AS n FROM social_submission_log').get().n, 2);
});
