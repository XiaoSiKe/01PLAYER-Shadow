import { useState } from 'react';
import { Icon, lineIcon } from './icons';
import { PlayerArchive } from './PlayerArchive';
import { SYSTEM_ACHIEVEMENTS } from '../shared/reward-catalog';
import { Frame } from './OfficialUi';
import { PixelIcon, vehicleIcon } from './PixelIcon';
import { Mainline } from './Mainline';
import { HomeFunds } from './LivingFunds';
import { Wardrobe } from './PersonalModules';
import Knowledge from './Knowledge';
import { Running, RunHistory, formatDistance, formatDuration } from './Running';
import { AchievementBook } from './Rewards';
import HealthMetrics from './HealthMetrics';
import {FeishuKnowledge} from './FeishuKnowledge';
import FeishuExcerpt from './FeishuExcerpt';
import { Button, Empty, fmt, Heading, Panel, Row } from './kit';
import { FileImport, Timeline } from './tools';
import { Analyze } from './Analyze';
import Decisions from './Decisions';
import CourseWeek from './CourseWeek';
import { day, request, playerPath } from './api';
import { name } from './specs';
import { sections } from './navigation';

export default function PersonalPages(props) {
  const { page, s, open, go, command, write, refresh, session, login } = props;
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [excerpt,setExcerpt]=useState(null);
  async function exportArchive() {
    if (exporting) return;
    setExporting(true);
    setExportError('');
    try {
      const file = await request(playerPath + 'export', undefined, undefined, {
        download: true,
      });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = '01player-export.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (e) {
      if (!e.sessionChanged && e.status !== 401) setExportError(e.message);
    } finally {
      setExporting(false);
    }
  }
  const d = s.domains || {},
    h = s.health || {},
    p = s.player || {},
    config = s.config || {},
    today = day(p.timezone);
  const at = (v) => fmt(v, p.timezone);
  const target = (id, icon, detail) => (
    <Row
      key={id}
      icon={lineIcon(icon)}
      title={sections[id]}
      detail={detail}
      onClick={() => go(id)}
    />
  );
  const btn = (label, act, row, kind) => (
    <Button kind={kind} onClick={() => open(act, row)}>
      {label}
    </Button>
  );
  const action = (label, route, data, msg) => (
    <Button onClick={() => command(route, data, msg)}>{label}</Button>
  );
  const items = (rows, render, empty) =>
    rows?.length ? rows.map(render) : <Empty>{empty}</Empty>;
  const addition = (title, button, act, children) => (
    <>
      <Heading title={title}>{btn(button, act, null, 'small')}</Heading>
      {children}
    </>
  );
  const reflection = (d.reflections || []).find((r) => r.localDate === today),
    goal = (d.goals || []).find((r) => r.status === 'active');
  let body;
  if (page === 'running') body = <Running {...props} />;
  if (page === 'wardrobe') body = <Wardrobe {...props} state={s} />;
  if (page === 'knowledge') body = <Knowledge {...props} state={s} />;
  if (page === 'me') {
    const latest = (d.achievements || []).filter((a) => a.unlocked)
      .sort((a, b) => String(b.unlockedAt || '').localeCompare(String(a.unlockedAt || '')))[0];
    body = (
      <>
        <PlayerArchive {...props} />
        <section className="hub-group me-hub" aria-labelledby="me-space-title">
          <h2 className="hub-title" id="me-space-title">我的空间</h2>
          <div className="list-group">
            {target('goals', 'flag', '主线、方向与待办')}
            {target('wardrobe', 'shirt', '服装、头饰与外观')}
            {target('badges', 'award', latest && (latest.title || SYSTEM_ACHIEVEMENTS.find(item => item.id === latest.id)?.title) ? '最近达成 · ' + (latest.title || SYSTEM_ACHIEVEMENTS.find(item => item.id === latest.id)?.title) : '成就条件与解锁进度')}
            <Row icon="friends" title="好友" detail="好友、邀请与共同目标" onClick={() => go('friends')} />
            {target('timeline', 'clock', '记录、来源与回收站')}
            {target('growth', 'growth', '笔记、待办、决定和生活记录')}
          </div>
        </section>
        <section className="hub-group me-hub" aria-labelledby="me-settings-title">
          <h2 className="hub-title" id="me-settings-title">数据与设置</h2>
          <div className="list-group">
            {target('lamp', 'recovery', '作息、语音观察和虚拟台灯')}
            {target('connections', 'disk', '导入训练与课表、导出个人档案')}
            <Row icon="leaf" title="生活偏好" detail="时区与就寝时间" onClick={() => open('preferences')} />
            <Row icon="settings" title="设置" detail="模型、联网搜索、MCP、技能与记忆" onClick={() => go('settings')} />
          </div>
        </section>
        {session?.role === 'admin' && <section className="hub-group me-hub" aria-labelledby="me-admin-title">
          <h2 className="hub-title" id="me-admin-title">站点管理</h2>
          <div className="list-group">{target('operations', 'chart', '服务健康、依赖更新与监控日志')}</div>
        </section>}
        {session && (
          <Button kind="muted me-logout" onClick={() => open('logout')}>
            退出当前账号
          </Button>
        )}
      </>
    );
  }
  if (page === 'reflection')
    body = (
      <>
        <Frame className="feature-frame">
          <div className="feature">
            <Icon name="leaf" size={28} />
            <small>{today}</small>
            <h2>{reflection ? '今天的回答' : '每天留一句自己的话'}</h2>
            {reflection && <p>{reflection.answer}</p>}
            {btn(
              reflection ? '修改今天的回答' : '写下回答',
              'reflection',
              reflection,
              'primary',
            )}
          </div>
        </Frame>
        <Heading title="当天安排" />
        {!goal && btn('先写下主线', 'goal', null)}
        <div className="actions">
          {action(
            reflection?.planConfirmed ? '计划已确认' : '确认当天计划',
            'domains/day.confirm',
            { mode: 'plan' },
            '当天计划已确认',
          )}
          {action(
            reflection?.reviewConfirmed ? '回顾已完成' : '完成当天回顾',
            'domains/day.confirm',
            { mode: 'review' },
            '回顾已完成',
          )}
        </div>
        <Heading title="过去的思考" />
        {items(
          (d.reflections || []).filter((x) => x.localDate !== today),
          (r) => (
            <Row key={r.id} title={r.answer} detail={r.localDate} />
          ),
          '此前的回答会保存在这里。',
        )}
      </>
    );
  if (page === 'health')
    body = (
      <>
        <div className="actions">
          {btn('记录训练或生活', 'record', null, 'primary')}
          {btn('记录此刻状态', 'health')}
        </div>
        <Row icon="run" title="户外跑步" detail={props.runner.active ? '查看进行中的跑步' : '开始跑步、查看运动记录'} onClick={() => go('running')} />
        <HealthMetrics snapshot={s.health} owner={p.id} zone={p.timezone} open={open} />
        <HomeFunds detailed state={s} go={go} login={login} />
        <Heading title="近 7 天训练" />
        <p>
          {h.weekly
            ? h.weekly.workouts + ' 场已记录训练'
            : '登录后查看训练统计。'}
        </p>
        {h.weekly?.running && <p className="weekly-running">跑步 {h.weekly.running.count} 场 · {formatDistance(h.weekly.running.distanceMeters)} 公里 · {formatDuration(h.weekly.running.activeSeconds)}</p>}
        <Panel icon="disk" label="导入 Hevy 训练 CSV">
          <FileImport
            zone={p.timezone}
            kind="csv"
            write={write}
            onDone={refresh}
          />
        </Panel>
        {target('timeline', 'clock', '训练明细、来源与合并')}
        {target('connections', 'disk', '管理 Hevy 只读连接')}
      </>
    );
  if (page === 'schedule')
    body = (
      <>
        <CourseWeek key={p.id || 'guest'} state={s} open={open} />
        <Panel icon="disk" label="导入 ICS 课表">
          <FileImport
            zone={p.timezone}
            kind="ics"
            write={write}
            onDone={refresh}
          />
        </Panel>
        {target('garage', 'bike', '查看停车点与通勤方式')}
      </>
    );
  if (page === 'goals')
    body = (
      <>
        <Mainline state={s} go={go} open={open} changeTaskStatus={props.changeTaskStatus} />
        <section className="life-direction">
          <div className="section-line"><h2>人生方向</h2>
            <button type="button" onClick={() => open('direction')}>{p.preferences?.lifeDirection ? '修改方向' : '写下方向'}</button></div>
          <p>{p.preferences?.lifeDirection || '你希望未来几年，把时间投入到什么事情上？'}</p>
        </section>
        {addition(
          '我的主线',
          '添加主线',
          'goal',
          items(
            d.goals,
            (r) => (
              <Panel
                key={r.id}
                label={r.title}
                detail={
                  name(r.status) +
                  ' · ' +
                  r.completedTasks +
                  '/' +
                  r.totalTasks +
                  ' 项待办完成'
                }
              >
                <p>理由 · {r.reason}</p>
                <p>下一步 · {r.nextStep}</p>
                <p>完成标准 · {r.criteria}</p>
                {btn('修改主线或状态', 'goal', r)}
                <Button onClick={() => go('tasks', { taskView: 'pending', goalId: r.id })}>查看这条主线的待办</Button>
              </Panel>
            ),
            '先写一条自己愿意探索的方向。',
          ),
        )}
        <Heading title="待办">{btn('新建待办', 'task', null, 'small')}</Heading>
        <Row title="查看全部待办" icon="flag" onClick={() => go('tasks')} />
        {target('reflection', 'leaf', '回答后确认当天计划')}
      </>
    );
  if (page === 'books')
    body = (
      <>
        {addition(
          '我的书架',
          '添加读物',
          'book',
          items(
            d.books,
            (r) => (
              <Row
                key={r.id}
                title={r.title}
                detail={[
                  r.status === 'reading' ? '在读' : name(r.status),
                  r.progress,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                onClick={() => open('book', r)}
              />
            ),
            '书架还是空的。',
          ),
        )}
        <div className="actions">
          {btn('记一次阅读', 'reading')}
          {btn('记摘录', 'excerpt')}
        </div>
        <Heading title="摘录与批注" />
        {items(
          d.excerpts,
          (r) => (
            <Panel key={r.id} label={r.quote} detail={r.note}>
              <p>{r.note || '可以从这条摘录开始练习。'}</p>
              {btn('从摘录建立练习', 'practice', {
                excerptId: r.id,
                title: r.quote,
              })}
            </Panel>
          ),
          '读到值得留下的一句，可以在这里记下。',
        )}
      </>
    );
  if (page === 'skills')
    body = (
      <>
        {addition(
          '学习目标',
          '添加目标',
          'skill',
          items(
            d.skills,
            (r) => <Row key={r.id} title={r.title} />,
            '还没有学习目标。',
          ),
        )}
        {addition(
          '练习与复习',
          '添加练习',
          'practice',
          items(
            d.practices,
            (r) => (
              <Row
                key={r.id}
                title={r.title}
                detail={r.dueAt ? '下次复习 · ' + at(r.dueAt) : '等待练习反馈'}
                onClick={() => open('practice', r)}
              />
            ),
            '完成一次练习并给出反馈后会安排复习。',
          ),
        )}
      </>
    );
  if (page === 'decisions')
    body = <Decisions state={s} write={write} open={open} go={go} />;
  if (page === 'garage')
    body = (
      <>
        {addition(
          '我的载具',
          '添加载具',
          'vehicle',
          items(
            d.vehicles,
            (r) => (
              <Row
                key={r.id}
                title={r.name}
                icon={
                  <span className="garage-sprite">
                    <PixelIcon name={vehicleIcon(r.kind)} size={40} />
                  </span>
                }
                detail={[
                  r.kind,
                  r.parking,
                  r.battery != null ? '电量 ' + r.battery + '%' : null,
                  r.distanceKm != null ? r.distanceKm + ' 公里' : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                onClick={() => open('vehicle', r)}
              />
            ),
            '可以记下自己的车和停车点。',
          ),
        )}
        {btn('记录一次出行', 'trip', null, 'primary')}
        <RunHistory owner={session?.id} revision={props.runner.revision} zone={p.timezone} />
      </>
    );
  if (page === 'journal')
    body = (
      <>
        {addition(
          '生活手记',
          '写日记',
          'journal',
          items(
            d.journals,
            (r) => (
              <Panel key={r.id} label={r.title} detail={at(r.createdAt)}>
                <p>{r.text || '已保存。'}</p>
              </Panel>
            ),
            '私人回忆、心情与日常都可以写在这里。',
          ),
        )}
      </>
    );
  if (page === 'badges')
    body = (
      <AchievementBook achievements={d.achievements} timezone={p.timezone} entered={d.survivalChapterAt} />
    );
  if (page === 'timeline')
    body = (
      <>
        <Timeline state={s} open={open} command={command} />
        <Heading title="回收站" />
        {items(
          h.trash,
          (r) => (
            <Panel key={r.id} label={r.title} detail={r.localDate}>
              <div className="actions">
                {action(
                  '恢复记录',
                  'health/restore',
                  { id: r.id, version: r.version },
                  '已恢复',
                )}
                {btn('永久清除', 'purge', r)}
              </div>
            </Panel>
          ),
          '回收站为空。',
        )}
      </>
    );
  if (page === 'analysis')
    body = <Analyze state={s} write={write} open={open} go={go} />;
  if (page === 'connections')
    body = (
      <>
        <FeishuKnowledge key={session?.id || 'guest'} signedIn={Boolean(session)} onUseInShadow={doc=>setExcerpt({owner:session?.id,doc})}/>
        {excerpt && session && session.id===excerpt.owner && <FeishuExcerpt doc={excerpt.doc}
          draftText={props.desk.get(null).text || ''}
          close={()=>setExcerpt(null)} append={props.askShadow}/>}
        {target('lamp','clock','管理作息数据与台灯授权')}
        <Panel icon="disk" label="导入 Hevy 训练 CSV">
          <FileImport
            zone={p.timezone}
            kind="csv"
            write={write}
            onDone={refresh}
          />
        </Panel>
        <Panel icon="calendar" label="导入 ICS 课表">
          <FileImport
            zone={p.timezone}
            kind="ics"
            write={write}
            onDone={refresh}
          />
        </Panel>
        <Panel
          icon="heart"
          label="Hevy 只读连接"
          detail={config.hevyConnected ? '已连接' : '待账户验证'}
        >
          {config.demo ? (
            <Empty>演示档案可以导入 CSV。请用个人模式连接真实账户。</Empty>
          ) : config.hevyConnected ? (
            <>
              <p>上次成功 · {at(config.hevyLastSync) || '尚未同步'}</p>
              <div className="actions">
                {action('同步 / 重试', 'connections/sync', {}, '同步完成')}
                {btn('断开连接', 'disconnect')}
              </div>
            </>
          ) : (
            btn('验证并连接', 'hevy')
          )}
        </Panel>
        {target('knowledge', 'book', '导入文件与个人笔记')}
        {target('analysis', 'book', '选择日期、类别与授权范围')}
        {session && (
          <Button kind="wide" disabled={exporting} onClick={exportArchive}>
            {exporting ? '正在导出…' : '导出我的档案（JSON）'}
          </Button>
        )}
        {exportError && (
          <p className="error" role="alert">
            {exportError}
          </p>
        )}
      </>
    );
  return body;
}
