import { calendarText } from './calendar-labels';
import {useState} from 'react';
import {Button,Modal} from './kit';

const categories={stress:'我自述有压力','evening-task':'晚间有事务','late-training':'晚间有训练'};
export function rhythmVoiceText(turn) {
  const span=turn.attachments?.voiceSource?.span;
  if (!span || turn.attachments.scheduleSource?.revoked || !Number.isInteger(span.start) || !Number.isInteger(span.end) ||
      span.start<0 || span.start>=span.end || span.end>turn.prompt.length) return '';
  return turn.prompt.slice(span.start,span.end);
}
function Category({value,onChange}) {
  return <label>这段原话的用途<select value={value} onChange={e=>onChange(e.target.value)}>
    <option value="" disabled>选择用途</option>
    {Object.entries(categories).map(([key,label])=><option key={key} value={key}>{label}</option>)}
  </select></label>;
}

export function AddRhythmObservation({turn,write,go,close}) {
  const voiceText=rhythmVoiceText(turn);
  const [quote,setQuote]=useState(voiceText.length<=240 ? voiceText : '');
  const [kind,choose]=useState('');
  const [busy,setBusy]=useState(false), [error,setError]=useState(''),[added,setAdded]=useState(false);
  async function submit(e){
    e.preventDefault();setBusy(true);setError('');
    try {
      await write('rhythm/observe',{sourceKind:'turn',sourceId:turn.seq,
        sourceVersion:turn.attachments.scheduleSource?.version ?? 1,quote:quote.trim(),kind});
      setAdded(true);
    } catch(e){if(!e.sessionChanged) setError(e.message);}
    finally {setBusy(false);}
  }
  return <Modal title="选取作息观察" onClose={close} busy={busy}>
    {added ? <><p>已存为候选。在作息页确认后才会用于当晚的安排。</p>
      <Button onClick={()=>{close();go('lamp');}}>去核对观察</Button></> :
      <form className="rhythm-form" onSubmit={submit}>
        <p>从这次发送的语音片段中选一段，作为有期限的自述。</p>
        <blockquote>{voiceText}</blockquote>
        <label>引用原话<textarea value={quote} maxLength={240} required onChange={e=>setQuote(e.target.value)}/></label>
        <Category value={kind} onChange={choose}/>
        {error && <p role="alert">{error} <button type="button" className="text-action" onClick={()=>{close();go('lamp');}}>查看作息设置</button></p>}
        <Button disabled={busy || !kind || !quote.trim() || !voiceText.includes(quote.trim())} type="submit">保存为候选</Button>
      </form>}
  </Modal>;
}

export function ObservationRow({row,run,busy,zone}) {
  const [editing,setEditing]=useState(false);
  const [quote,setQuote]=useState(row.quote),[kind,choose]=useState(row.kind);
  const act=(action,fields={})=>run('rhythm/review',{id:row.id,version:row.version,action,...fields});
  const when=value=>calendarText(new Date(value).toLocaleDateString('zh-CN',{timeZone:zone,month:'long',day:'numeric'}));
  return <article className="rhythm-observation">
    <strong>{categories[row.kind]} · {row.status==='confirmed'?'已确认':'待核对'}</strong>
    <p>{row.quote}</p><small>{row.sourceKind==='turn'?'语音对话':'语音委托'} · {when(row.sourceAt)} · {when(row.expiresAt)} 到期</small>
    {editing ? <div className="rhythm-form">
      <label>修改引用的原文片段<textarea value={quote} maxLength={240} onChange={e=>setQuote(e.target.value)}/></label>
      <Category value={kind} onChange={choose}/>
      <Button disabled={busy || !quote.trim()} onClick={async()=>{if(await act('correct',{quote:quote.trim(),kind})) setEditing(false);}}>保存更正</Button>
      <Button onClick={()=>setEditing(false)}>取消</Button></div> :
      <div className="actions">
        {row.status==='candidate' && <Button disabled={busy} onClick={()=>act('confirm')}>确认这条观察</Button>}
        <Button disabled={busy} onClick={()=>setEditing(true)}>更正</Button>
        <Button disabled={busy} onClick={()=>act('withdraw')}>撤回并删除</Button>
      </div>}
  </article>;
}
