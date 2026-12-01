import { useEffect, useRef, useState } from 'react';
import Avatar from './Avatar';
import { headwear, outfits, worn } from '../shared/wardrobe';
import { Button, Heading } from './kit';
import { Frame } from './OfficialUi';
import { Icon } from './icons';
import { day } from './api';
import './personal-modules.css';

export function HomeCharacter({ state = {} }) {
  const appearance = state.player?.avatar || {};
  return <section className="home-character" aria-label="玩家角色">
    <Avatar appearance={appearance} />
    <div>
      <h2>{appearance.nickname || state.player?.name || '我的角色'}</h2>
      <small>{outfits[worn(outfits, appearance.outfit)]}</small>
    </div>
  </section>;
}

export function DailyCheckin({ state = {}, write, refresh }) {
  const summary = state.personal;
  const zone = state.player?.timezone;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    if (!summary || !state.player?.id) return;
    // Sleep, tab suspension and a timezone change can all move the player's date.
    const checkDay = () => {
      if (!document.hidden && day(zone) !== summary.today) latest.current?.();
    };
    const timer = setInterval(checkDay, 30000);
    document.addEventListener('visibilitychange', checkDay);
    checkDay();
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', checkDay);
    };
  }, [summary?.today, zone, state.player?.id]);

  async function stamp() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await write('personal/checkin', { day: day(zone) });
      await refresh?.();
    } catch (e) {
      if (!e.sessionChanged && e.status !== 401) setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return <section className="home-checkin" aria-label="每日打卡">
    <div className="personal-check-copy">
      <Icon name="calendar" size={20} />
      <div><h2>每日打卡</h2><small>{summary?.streak ? '已连续 ' + summary.streak + ' 天' :
        summary?.today || day(zone)}</small></div>
    </div>
    <Button kind="small" disabled={busy || summary?.checkedIn} onClick={stamp}>
      {summary?.checkedIn ? '今日已打卡' : busy ? '正在打卡…' : '今日打卡'}
    </Button>
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}

export function Wardrobe({ state = {}, write, refresh, open }) {
  const player = state.player || {};
  const saved = player.avatar || {};
  const [selection, setSelection] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const outfit = selection?.outfit ?? worn(outfits, saved.outfit);
  const cap = selection?.headwear ?? worn(headwear, saved.headwear);
  const changed = outfit !== worn(outfits, saved.outfit) || cap !== worn(headwear, saved.headwear);
  const version = selection?.version ?? player.version ?? 0;

  async function wear() {
    setBusy(true);
    setError('');
    try {
      await write('profile/save', { version, avatar: { outfit, headwear: cap } });
      setSelection(null);
      await refresh?.('装扮已保存');
    } catch (e) {
      if (!e.sessionChanged && e.status !== 401) setError(e.message);
      if (e.status === 409) setSelection(null);
    } finally {
      setBusy(false);
    }
  }
  return <>
    <Heading title="我的衣橱" />
    <Frame className="wardrobe-preview"><Avatar appearance={{ ...saved, outfit, headwear: cap }} />
      <strong>{saved.nickname || player.name || '我的角色'}</strong>
    </Frame>
    {[['outfit', '服装', outfits, outfit], ['headwear', '头饰', headwear, cap]].map(([key, label, choices, selected]) =>
      <fieldset className="wardrobe-choices" key={key}>
        <legend>{label}</legend>
        {Object.entries(choices).map(([value, text]) => <label key={value}>
          <input type="radio" name={key} value={value} checked={selected === value} disabled={busy}
            onChange={() => {
              setError('');
              setSelection({ outfit, headwear: cap, version, [key]: value });
            }} />
          <span>{text}</span>
        </label>)}
      </fieldset>)}
    <div className="actions">
      <Button kind="primary" disabled={!changed || busy} onClick={wear}>{busy ? '保存中…' : '穿上这套'}</Button>
      <Button onClick={() => open('avatar')}>调整发型与外观</Button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
  </>;
}
