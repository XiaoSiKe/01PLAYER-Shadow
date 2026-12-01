import { useState } from 'react';
import ChoiceSelect from './ChoiceSelect';
import SocialReview from './SocialReview';
import { socialPrivacyDefaults, socialVisibility } from '../shared/social-privacy.js';

function choices(player) {
  return Object.fromEntries(Object.entries(socialPrivacyDefaults)
    .map(([key, fallback]) => [key, player.preferences?.[key] ?? fallback]));
}

function SiteSettings({ config, write, reload }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  async function toggle() {
    setBusy(true);
    try {
      await write('social/site', { allowSquareRequests: !config.squareRequestsEnabled, revision: config.socialSiteRevision });
      await reload();
      setStatus('全站设置已保存。');
    } catch (e) { setStatus(e.message); }
    finally { setBusy(false); }
  }
  return <section className="social-settings-site" aria-label="管理员设置">
    <h2>全站管理</h2>
    <label className="settings-toggle"><input type="checkbox" checked={config.squareRequestsEnabled}
      onChange={toggle} disabled={busy} />开放广场好友申请</label>
    <p>关闭后，所有玩家仍可在「好友」中搜索并发送邀请。</p>
    {status && <p role="status">{status}</p>}
    <SocialReview write={write} />
  </section>;
}

export default function SocialPrivacySettings({ s, session, reload, write }) {
  const [saved, setSaved] = useState(() => choices(s.player));
  const [form, setForm] = useState(saved);
  const [version, setVersion] = useState(s.player.version);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [conflict, setConflict] = useState(false);
  const dirty = Object.keys(saved).some(key => saved[key] !== form[key]);
  function update(key, value) {
    setForm(prev => ({ ...prev, [key]: value }));
    setStatus('');
  }
  function restore(player) {
    const next = choices(player);
    setSaved(next);
    setForm(next);
    setVersion(player.version);
    setConflict(false);
  }
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const result = await write('profile/save', { version, preferences: form });
      restore(result);
      await reload();
      setStatus('社交隐私设置已保存。');
    } catch (err) {
      setConflict(err.status === 409);
      setStatus(err.message);
    } finally { setBusy(false); }
  }
  return <>
    <form onSubmit={save}>
      <fieldset className="settings-fields" disabled={busy}>
        {[['schoolVisibility','谁可以看我的学校'],['majorVisibility','谁可以看我的专业']].map(([key, label]) =>
          <label key={key}>{label}
            <ChoiceSelect aria-label={label} value={form[key]} onChange={e => update(key, e.target.value)}>
              {Object.entries(socialVisibility).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </ChoiceSelect>
          </label>)}
        <label className="settings-toggle"><input type="checkbox" checked={form.allowSquareRequests}
          onChange={e => update('allowSquareRequests', e.target.checked)} />允许别人从广场加我为好友</label>
        {s.config?.squareRequestsEnabled === false && <p>管理员已关闭全站广场好友申请。</p>}
        <button type="submit" className="settings-primary" disabled={!dirty || conflict}>保存设置</button>
      </fieldset>
    </form>
    {status && <p role="status">{status}</p>}
    {conflict && <button className="settings-link" onClick={() => { restore(s.player); setStatus('已载入最新设置。'); }}>载入最新设置</button>}
    {session.role === 'admin' && <SiteSettings config={s.config} write={write} reload={reload} />}
  </>;
}
