import { calendarText } from './calendar-labels';
import { useState } from 'react';
import { SYSTEM_ACHIEVEMENTS, REWARD_TIERS } from '../shared/reward-catalog';
import { Icon } from './icons';
import { PixelIcon } from './PixelIcon';
import { Frame } from './OfficialUi';
import './rewards.css';

const filters = [
  ['all', '全部'],
  ['earned', '已解锁'],
  ['locked', '未解锁'],
];

export function AchievementBook({ achievements, timezone, entered }) {
  const [filter, setFilter] = useState('all');
  const byId = new Map((achievements || []).map((item) => [item.id, item]));
  const rows = SYSTEM_ACHIEVEMENTS.map((definition) => ({
    ...definition,
    progress: 0,
    unlocked: false,
    ...byId.get(definition.id),
  }));
  const earned = rows.filter((row) => row.unlocked).length;
  const hidden = (achievements || []).filter((item) => item.hidden && item.unlocked);
  const visible = rows.filter(
    (row) => filter === 'all' || (filter === 'earned') === row.unlocked,
  );
  const firstTier = visible[0]?.tier;
  return (
    <section className="reward-book" aria-label="成就图鉴">
      <Frame className="reward-overview">
        <div className="reward-summary">
          <PixelIcon name="trophy" size={44} />
          <div>
            <span>已解锁成就</span>
            <div className="reward-count">
              <strong>{earned}</strong> / {rows.length}
              {hidden.length > 0 && <small> · 隐藏 {hidden.length} 枚</small>}
            </div>
          </div>
          <progress
            className="reward-meter"
            aria-label="成就收集进度"
            value={earned}
            max={rows.length}
          />
        </div>
      </Frame>
      <div
        className="page-tabs reward-filters"
        role="group"
        aria-label="筛选成就"
      >
        {filters.map(([value, label]) => (
          <button
            type="button"
            key={value}
            aria-pressed={filter === value}
            onClick={() => setFilter(value)}
          >
            {label}
          </button>
        ))}
      </div>
      {entered && !hidden.length && filter !== 'locked' && (
        <div className="reward-chapter-entry">
          <PixelIcon name="flag" size={30} />
          <div><small>进行中的副本</small><h3>任务目标《存活》</h3>
          <p>下次有余力时，回来更新健康自评和生活费余量。</p></div>
        </div>
      )}
      {filter !== 'locked' && hidden.map((item) => (
        <div key={item.id} className="reward-chapter-entry" data-achievement={item.id}>
          <PixelIcon name={item.icon} size={38} />
          <div><small>隐藏成就 · 已解锁</small><h3>{item.title}</h3>
          <p>{item.message}</p><small>解锁于 <time dateTime={item.unlockedAt}>
            {calendarText(new Intl.DateTimeFormat('zh-CN', { timeZone: timezone, dateStyle: 'medium' }).format(new Date(item.unlockedAt)))}
          </time></small></div>
        </div>
      ))}
      {!visible.length && !(filter === 'earned' && hidden.length) && (
        <p className="empty">
          {filter === 'earned'
            ? '还没有解锁成就。点「全部」查看第一枚的条件。'
            : '全部成就都已解锁。'}
        </p>
      )}
      {REWARD_TIERS.map((label, index) => {
        const tier = index + 1;
        const tierRows = visible.filter((item) => item.tier === tier);
        if (!tierRows.length) return null;
        const all = rows.filter((item) => item.tier === tier);
        return (
          <details
            key={filter + '-' + tier}
            className="reward-tier"
            open={tier === firstTier}
          >
            <summary className="reward-tier-head">
              <strong>{label}</strong>
              <small>
                {all.filter((item) => item.unlocked).length} / {all.length}{' '}
                已解锁
              </small>
              <Icon name="down" size={16} />
            </summary>
            <div className="reward-list">
              {tierRows.map((item) => (
                <details
                  key={item.id}
                  className="reward-row"
                  data-unlocked={item.unlocked}
                  data-achievement={item.id}
                >
                  <summary>
                    <PixelIcon
                      name={item.icon}
                      size={30}
                      muted={!item.unlocked}
                    />
                    <span className="reward-copy">
                      <strong>{item.title}</strong>
                      <small>{item.condition}</small>
                    </span>
                    <span className="reward-state">
                      {item.unlocked
                        ? '已解锁'
                        : item.progress + '/' + item.threshold}
                    </span>
                    <Icon name="down" size={13} />
                  </summary>
                  <div className="reward-detail">
                    <p>{item.message}</p>
                    {item.unlockedAt && (
                      <small>
                        解锁于{' '}
                        <time dateTime={item.unlockedAt}>
                          {calendarText(new Intl.DateTimeFormat('zh-CN', {
                            timeZone: timezone,
                            dateStyle: 'medium',
                          }).format(new Date(item.unlockedAt)))}
                        </time>
                      </small>
                    )}
                  </div>
                </details>
              ))}
            </div>
          </details>
        );
      })}
    </section>
  );
}
