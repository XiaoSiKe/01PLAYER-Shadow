import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Button, Modal } from './kit';
import { Icon } from './icons';
import './voice-recording.css';

const statuses = {
  opening: '正在打开麦克风', connecting: '正在连接识别', listening: '正在听',
  finishing: '正在整理最后一句', error: '语音输入已暂停',
};
const waveSize = 16;
const floorDb = -60;
const toDb = rms => 20 * Math.log10(rms);

function InputMeter({ levels, live, status }) {
  // Each pair of 40 ms frames fills one bar. The newest sound is next to the microphone.
  const wing = Array.from({ length: waveSize }, (_, i) => {
    const end = levels.length - 2 * i;
    const peak = live ? Math.max(levels[end - 1] || 0, levels[end - 2] || 0) : 0;
    const amount = (Math.max(floorDb, toDb(peak)) - floorDb) / -floorDb;
    return <i key={i} style={{ transform: 'scaleY(' + (0.05 + 0.95 * amount ** 1.5) + ')' }} />;
  });
  const recent = live ? levels.slice(-5) : [];
  const db = recent.length ? toDb(Math.sqrt(recent.reduce((sum, n) => sum + n * n, 0) / recent.length)) : null;
  const reading = db == null ? '—' : db === -Infinity ? '−∞' : String(Math.round(db)).replace('-', '−');
  return (
    <div className="voice-monitor">
      <div className="voice-levels" role="meter" aria-label="麦克风输入电平" aria-valuemin={floorDb} aria-valuemax={0}
        aria-valuenow={Math.max(floorDb, Math.round(db ?? floorDb))} aria-valuetext={db == null ? '暂无读数' : reading + ' dBFS'}>
        <span className="voice-wing voice-wing-left" aria-hidden="true">{wing}</span>
        <span className="voice-meter-mic" aria-hidden="true"><Icon name="shadow-voice" size={26} /></span>
        <span className="voice-wing" aria-hidden="true">{wing}</span>
      </div>
      <div className="voice-signal-caption">
        <span role="status">{statuses[status]}</span>
        {live && <span className="voice-db" aria-hidden="true">{reading} dBFS</span>}
      </div>
    </div>
  );
}

export default function VoiceRecordingPanel({ status, elapsed, parts, levels, error, hasFinal, cancel, finish, retry, holding, cancelArmed }) {
  const transcript = useRef(null);
  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [parts]);
  const live = status === 'connecting' || status === 'listening';
  const failed = status === 'error';
  const clock = [Math.floor(elapsed / 60), elapsed % 60].map(n => String(n).padStart(2, '0')).join(':');
  const header = id => <header className="voice-panel-header">
    <h2 id={id} tabIndex={-1} className="voice-panel-title">语音输入</h2>
    <time className="voice-clock" aria-label={'已录音 ' + elapsed + ' 秒'}>{clock}</time>
  </header>;
  const stage = <div className="voice-stage">
    <InputMeter levels={levels} live={live} status={status} />
    <div className="voice-copy" hidden={!parts.length && !failed} ref={transcript}>
      <div className="voice-transcript">
        <span aria-live="polite" aria-relevant="additions">{parts.filter(p => p.final).map(p => <span key={p.segment}>{p.text}</span>)}</span>
        <span className="voice-partial">{parts.filter(p => !p.final).map(p => p.text).join('')}</span>
      </div>
      {failed && <p role="alert" className="voice-error">{error}</p>}
    </div>
  </div>;
  if (holding && !failed) return createPortal(
    <section className="voice-recording voice-recording--hold" aria-label="语音输入" data-cancel={cancelArmed}>
      {header()}
      {stage}
      <div className="voice-hold-hint" role="status">
        <Icon name="down" size={16} />
        <strong>{cancelArmed ? '松手取消' : '松手发送'}</strong>
        {!cancelArmed && <span>上滑取消</span>}
      </div>
    </section>, document.body,
  );
  return (
    <Modal title="语音输入" className="voice-recording" initialFocus=".voice-panel-title" onClose={cancel} renderHeader={header}>
      {stage}
      <div className="voice-actions">
        <Button className="voice-action-icon" aria-label="取消" title="取消录音" onClick={cancel}><Icon name="close" size={22} /></Button>
        {failed && <Button kind={hasFinal ? '' : 'primary'} className="voice-action-icon" aria-label="重试" title="重新录音" onClick={retry}>
          <Icon name="refresh" size={22} />
        </Button>}
        {(!failed || hasFinal) && <Button kind="primary" className={failed ? 'voice-finish' : 'voice-finish voice-action-icon voice-send-icon'}
          aria-label={failed ? undefined : '发送'} title={failed ? undefined : '发送'} disabled={!live && !failed} onClick={finish}>
          {failed ? '保留已识别文字' : <Icon name="arrow" size={22} />}
        </Button>}
      </div>
    </Modal>
  );
}
