import { calendarText } from './calendar-labels';
import { dateLabel } from './calendar-labels';
import { DetailBack } from './PageTools';
import { useState } from 'react';
import { Analyze } from './Analyze';
import { Button, Empty, Heading, Panel } from './kit';
import { playerPath, request } from './api';

function Sources({ id, snapshot }) {
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function read() {
    setBusy(true);
    setRows(null);
    setError('');
    try {
      const data = await request(playerPath + 'decisions/evidence?id=' + encodeURIComponent(id));
      setRows({ snapshot, records: data.records });
    } catch (e) {
      if (!e.sessionChanged) setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const records = rows?.snapshot === snapshot ? rows.records : null;
  return <>
    <Button disabled={busy} onClick={read}>{busy ? '正在读取…' : '查看决定依据'}</Button>
    {error && <p role="alert">{error}</p>}
    {records?.length === 0 && <p role="status">这次关联的记录目前均不可查看。</p>}
    {records?.map(row => <p key={row.id}><strong>{row.label}</strong><br />{calendarText(row.date)} · {row.text}</p>)}
  </>;
}

export default function Decisions({ state, write, open, go }) {
  const [decision, setDecision] = useState(null);
  const records = state.domains?.decisions || [];
  if (decision) return <>
    <DetailBack label="我的决定" onClick={() => setDecision(null)}/>
    <Heading title="用个人记录比较选项" />
    <Analyze state={state} write={write} open={open} go={go} decision={decision} />
  </>;
  return <>
    <Heading title="我的决定"><Button kind="small" onClick={() => open('decision')}>记录决定</Button></Heading>
    <Button kind="primary" onClick={() => setDecision({})}>用个人记录比较选项</Button>
    {records.length === 0 && <Empty>把正在纠结的事和备选项记下来。</Empty>}
    {records.map(r => <Panel key={r.id} label={r.title} detail={r.reviewDate ? '回看日 · ' + dateLabel(r.reviewDate,true) : r.choice}>
      <p>{r.options.join(' / ')}</p>
      {r.reason && <p>{r.reason}</p>}
      {r.choice && <p>已选择 · {r.choice}</p>}
      {r.nextStep && <p>下一步 · {r.nextStep}</p>}
      {r.result && <p>结果 · {r.result}</p>}
      {Boolean(r.hasEvidence) && <Sources key={r.updatedAt} id={r.id} snapshot={state} />}
      <div className="actions">
        <Button onClick={() => open('decision', r)}>编辑与回看</Button>
        <Button onClick={() => setDecision(r)}>比较这项决定</Button>
      </div>
    </Panel>)}
  </>;
}
