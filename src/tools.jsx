import CourseSubscriptions from './CourseSubscriptions';
import { dateLabel } from './calendar-labels';
import { recordedMetrics } from './metrics';
import ChoiceSelect from './ChoiceSelect';
import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Empty, fmt, Panel, Row } from './kit';
import { newKey, playerPath, request, sessionVersion } from './api';
import { name } from './specs';
export function FileImport({ kind, write, onDone, zone, login }) {
  const course = kind === 'ics',
    [file, setFile] = useState(null),
    [source, setSource] = useState(''),
    [result, show] = useState(null),
    [error, setError] = useState(''),
    [working, busy] = useState(false);
  const [method, setMethod] = useState('');
  const key = useRef(''),
    picker = useRef(null);
  const [matches, choose] = useState({});
  const [visible, setVisible] = useState(30);
  async function submit(commit, offset) {
    if (!file || working) return;
    busy(true);
    setError('');
    const marker = sessionVersion;
    try {
      if (file.size > 2_000_000) throw Error('请选择小于 2 MB 的文件。');
      const content = await file.text();
      if (marker !== sessionVersion) return;
      const body = course
        ? {
            ics: content,
            calendarId: source.trim() || file.name,
            ...(offset == null ? {} : { offset }),
          }
        : {
            csv: content,
            ...(commit
              ? { matches: Object.values(matches).filter(Boolean) }
              : {}),
          };
      const route = course
        ? 'domains/' + (commit ? 'course.import' : 'course-preview')
        : 'health/' + (commit ? 'import' : 'preview');
      const response = await write(
        route,
        body,
        commit ? key.current : newKey(),
      );
      if (commit) {
        show(null);
        setFile(null);
        setMethod('');
        choose({});
        if (picker.current) picker.current.value = '';
        await onDone(
          course
            ? '课表已导入，共 ' + response.count + ' 节课。'
            : '训练已导入。新增 ' +
                (response.created || 0) +
                ' 场，补齐 ' +
                (response.updated || 0) +
                ' 场，跳过 ' +
                (response.skipped || 0) +
                ' 场。',
        );
      } else if (offset != null) {
        show((old) => ({ ...response, rows: [...old.rows, ...response.rows] }));
        setVisible((n) => n + 30);
      } else show(response);
    } catch (e) {
      setError(e.message);
    } finally {
      busy(false);
    }
  }
  const fileInput = <input
    ref={picker}
    type="file"
    hidden={course}
    aria-label={course ? 'ICS 课表文件' : undefined}
    accept={course ? '.ics,text/calendar' : '.csv,text/csv'}
    disabled={working}
    onChange={(e) => {
      const f = e.target.files[0];
      if (course && f) setMethod('file');
      setFile(f || null);
      setVisible(30);
      setSource(f?.name || '');
      choose({});
      show(null);
      setError('');
      key.current = newKey();
    }}
  />;
  return (
    <div>
      <p className="hint">
        {course
          ? '可导入 ICS 课表文件，或通过日历链接订阅。订阅后每小时自动同步一次。'
          : '从 Hevy 导出训练 CSV。系统会核对已有记录，让你确认可能重复的训练。'}
      </p>
      {course ? <>
        {fileInput}
        {!method ? <Button kind="primary" onClick={login || (()=>setMethod('choose'))}>导入课表</Button> :
          <div className="actions">
            <Button disabled={working} onClick={()=>picker.current.click()}>{file ? '重新选择文件' : '选择 ICS 文件'}</Button>
            <Button disabled={working} onClick={()=>{
              setMethod('link'); setFile(null); show(null); setError('');
              if (picker.current) picker.current.value = '';
            }}>订阅链接</Button>
          </div>}
        {method === 'link' && <CourseSubscriptions write={write} onDone={onDone} zone={zone}/>}
      </> : <label className="community-field field"><span>Hevy 训练 CSV</span>{fileInput}</label>}
      {course && file && (
        <label className="community-field field">
          <span>课表来源名</span>
          <input
            value={source}
            disabled={working}
            onChange={(e) => {
              setSource(e.target.value);
              show(null);
              key.current = newKey();
            }}
          />
          <small>更新同一份课表时沿用此名。</small>
        </label>
      )}
      {result && (
        <div className="receipt">
          <strong>
            预览 · {result.count} {course ? '节课' : '场训练'}
          </strong>
          {(result.rows || result.workouts || [])
            .slice(0, visible)
            .map((v, i) => (
              <div key={v.externalId || i}>
                <Row
                  title={v.title}
                  detail={
                    course
                      ? [fmt(v.startsAt, zone), v.location]
                          .filter(Boolean)
                          .join(' · ')
                      : [
                          dateLabel(v.localDate,true),
                          v.setCount + ' 组',
                          {
                            new: '新增',
                            existing: '已存在',
                            updated: '更新明细',
                            candidate: '待确认',
                            matched: '已匹配',
                            deleted: '已删除',
                          }[v.status],
                        ]
                          .filter(Boolean)
                          .join(' · ')
                  }
                />
                {!course && v.candidates?.length > 0 && (
                  <label className="community-field field">
                    <span>关联已有训练</span>
                    <ChoiceSelect
                      aria-label="关联已有训练"
                      disabled={working}
                      value={matches[v.externalId]?.keepId || ''}
                      onChange={(e) => {
                        const hit = v.candidates.find(
                          (x) => x.id === e.target.value,
                        );
                        choose((old) => ({
                          ...old,
                          [v.externalId]: hit
                            ? {
                                externalId: v.externalId,
                                keepId: hit.id,
                                keepVersion: hit.version,
                              }
                            : null,
                        }));
                        key.current = newKey();
                      }}
                    >
                      <option value="">
                        {v.status === 'matched'
                          ? '采用明确匹配'
                          : '暂不合并，导入后可核对'}
                      </option>
                      {v.candidates.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title}
                        </option>
                      ))}
                    </ChoiceSelect>
                  </label>
                )}
              </div>
            ))}
          {result.count > visible && (
            <Button
              disabled={working}
              onClick={() => {
                if (
                  course &&
                  result.nextOffset != null &&
                  visible + 30 > result.rows.length
                )
                  submit(false, result.nextOffset);
                else setVisible((n) => n + 30);
              }}
            >
              查看更多预览
            </Button>
          )}
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {(!course || file) && <Button
        disabled={!file || working}
        kind="primary"
        onClick={() => submit(!!result)}
      >
        {working ? '处理中…' : result ? '确认导入' : '预览文件'}
      </Button>}
    </div>
  );
}

export function Timeline({ state, open, command }) {
  const health = state.health || {},
    [older, more] = useState([]),
    [after, setAfter] = useState(undefined),
    [err, fail] = useState(''),
    [busy, lock] = useState(false);
  const revision = useRef(0);
  useLayoutEffect(() => {
    more([]);
    setAfter(undefined);
    lock(false);
    fail('');
    return () => { revision.current++; };
  }, [state.health]);
  const cursor = after === undefined ? health.nextCursor : after;
  const records = [];
  const seen = new Set();
  for (const row of [...(health.records || []), ...older]) {
    if (seen.has(row.id)) continue;
    records.push(row);
    seen.add(row.id);
  }
  async function next() {
    if (!cursor || busy) return;
    const current = ++revision.current;
    lock(true);
    fail('');
    try {
      const v = await request(
        playerPath + 'timeline?cursor=' + encodeURIComponent(cursor),
      );
      if (current !== revision.current) return;
      more((rows) => [...rows, ...v.records]);
      setAfter(v.nextCursor);
    } catch (e) {
      if (current === revision.current) fail(e.message);
    } finally {
      if (current === revision.current) lock(false);
    }
  }
  return (
    <>
      {(health.candidates || []).map((x) => (
        <div className="receipt" key={x.mergeId + x.keepId}>
          <strong>可能是同一场训练</strong>
          <p>
            {dateLabel(x.localDate,true)} · {x.keepTitle} / {x.mergeTitle}
          </p>
          <div className="actions">
            <Button
              onClick={() =>
                command(
                  'health/merge',
                  { keepId: x.keepId, mergeId: x.mergeId },
                  '记录已合并',
                )
              }
            >
              合并明细
            </Button>
            <Button
              onClick={() =>
                command(
                  'health/keep-separate',
                  { keepId: x.keepId, mergeId: x.mergeId },
                  '已保留两场',
                )
              }
            >
              保留两场
            </Button>
          </div>
        </div>
      ))}
      {records.length ? (
        records.map((r) => (
          <Panel
            key={r.id}
            label={r.title}
            detail={[dateLabel(r.localDate,true), name(r.period), name(r.kind)]
              .filter(Boolean)
              .join(' · ')}
          >
            <p>
              {[
                r.notes,
                r.durationMinutes != null ? r.durationMinutes + ' 分钟' : null,
                r.tags?.join('、'),
              ]
                .filter(Boolean)
                .join(' · ') || '已保存这次记录。'}
            </p>
            {recordedMetrics(r.details)
              .filter((m) => m.value !== null)
              .map((m) => (
                <p className="meta" key={m.key}>
                  {m.label} · {m.value} / 100（自评）
                </p>
              ))}
            {r.kind === 'meal' && r.details?.satietyGain != null && (
              <p className="meta">
                本餐预计减少的饥饿值 · {r.details.satietyGain}
              </p>
            )}
            <p className="meta">
              来源 ·{' '}
              {(r.sources || []).map((s) => name(s.provider)).join('、') ||
                '手记'}
              {r.startedAt
                ? ' · ' + fmt(r.startedAt, state.player?.timezone)
                : ''}
            </p>
            {(r.details?.exercises || []).map((x, i) => (
              <div key={i}>
                <strong>
                  {x.title} · {x.sets.length} 组
                </strong>
                {x.sets.map((set, j) => (
                  <small key={j} className="meta">
                    第 {j + 1} 组{' '}
                    {[
                      set.reps != null ? set.reps + ' 次' : '',
                      set.weightKg != null ? set.weightKg + ' kg' : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                ))}
              </div>
            ))}
            <div className="actions">
              <Button onClick={() => open('edit', r)}>更正</Button>
              {state.domains?.sharedGoals?.some(
                (g) => g.status === 'accepted',
              ) && (
                <>
                  <Button onClick={() => open('link-goal', r)}>
                    关联共同目标
                  </Button>
                  <Button onClick={() => open('unlink-goal', r)}>
                    撤销这次贡献
                  </Button>
                </>
              )}
              {(r.mergedIds || []).map((id) => (
                <Button
                  key={id}
                  onClick={() =>
                    command('health/unmerge', { mergeId: id }, '已拆回原记录')
                  }
                >
                  撤销合并
                </Button>
              ))}
              <Button onClick={() => open('delete-record', r)}>删除</Button>
            </div>
          </Panel>
        ))
      ) : (
        <Empty>记录生活后，在这里按发生时间回看。</Empty>
      )}
      {cursor && (
        <Button disabled={busy} onClick={next}>
          加载更早记录
        </Button>
      )}
      {err && <p className="error" role="alert">{err}</p>}
    </>
  );
}
