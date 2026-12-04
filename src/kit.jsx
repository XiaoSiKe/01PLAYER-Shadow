import { calendarText } from './calendar-labels';
import { useEffect, useId, useRef, useState } from 'react';
import ChoiceSelect from './ChoiceSelect';
import { Icon } from './icons';
import { PriorityChoices } from './TaskChoices';
import { PixelIcon } from './PixelIcon';
import ExerciseEditor from './ExerciseEditor';
import { newKey, wallInstants, resolveWallTime, request, playerPath } from './api';
import { Button } from './OfficialUi';
export { Button } from './OfficialUi';
export function Heading({ title, icon, children }) {
  return (
    <div className="section-title">
      <h2>
        {icon && <Icon name={icon} />} {title}
      </h2>
      {children}
    </div>
  );
}
export function Row({ title, detail, icon, children, onClick }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag className="row" {...(onClick ? { type: 'button', onClick } : {})}>
      {typeof icon === 'string' ? (
        <span className="row-icon">
          <Icon name={icon} />
        </span>
      ) : (
        icon
      )}
      <span className="row-copy">
        <strong>{title}</strong>
        {detail && <small>{detail}</small>}
      </span>
      {children}
      {onClick && <Icon name="chevron" size={16} />}
    </Tag>
  );
}
export function Panel({ label, detail, children, icon, onToggle }) {
  return (
    <details className="panel" onToggle={onToggle}>
      <summary>
        {icon && (
          <span className="row-icon">
            <Icon name={icon} />
          </span>
        )}
        <span>
          <strong>{label}</strong>
          {detail && <small>{detail}</small>}
        </span>
        <Icon name="down" size={15} />
      </summary>
      <div className="panel-content">{children}</div>
    </details>
  );
}
export function Empty({ children }) {
  return <p className="empty">{children}</p>;
}
const displayClocks = new Map();
export function fmt(value, zone) {
  if (!value) return '';
  if (/^\d{4}-\d\d-\d\d$/.test(value)) return calendarText(value);
  const d = new Date(value);
  if (Number.isNaN(+d)) return String(value);
  // A timeline can render dozens of timestamps for the same profile zone.
  let clocks = displayClocks.get(zone);
  if (!clocks) {
    const options = { timeZone: zone, month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' };
    clocks = {
      year: new Intl.DateTimeFormat('en', { timeZone: zone, year: 'numeric' }),
      recent: new Intl.DateTimeFormat('zh-CN', options),
      previous: new Intl.DateTimeFormat('zh-CN', { ...options, year: 'numeric' }),
    };
    displayClocks.set(zone, clocks);
  }
  const sameYear = clocks.year.format(d) === clocks.year.format(Date.now());
  return calendarText((sameYear ? clocks.recent : clocks.previous).format(d));
}
export const choices = (rows) =>
  rows.map((x) => [x.id, x.title || x.name || x.playerName || x.id]);
export const fld = (key, label, type = 'text', extra = {}) => ({
  key,
  label,
  type,
  ...extra,
});
export function Fields({ fields, values, set }) {
  return fields.map((f) => {
    if (f.when && !f.when(values)) return null;
    const v = values[f.key] ?? '',
      id = 'field-' + f.key;
    const label = f.labelByKind?.[values.kind] ?? f.label;
    if (f.type === 'importance')
      return <PriorityChoices key={f.key} label={label} value={Number(v) === 1 ? 0 : 1}
        onChange={rank=>set(f.key, rank === 0 ? '1' : '0')}/>;
    if (f.type === 'radio')
      return (
        <fieldset key={f.key} className="field ledger-choices">
          <legend>{label}</legend>
          <div>{f.options.map(([value, text]) => (
            <label key={value}>
              <input type="radio" name={f.key} value={value} checked={String(v) === value}
                required={f.required} onChange={() => set(f.key, value)} />
              <span>{text}</span>
            </label>
          ))}</div>
        </fieldset>
      );
    if (f.type === 'exercises')
      return (
        <ExerciseEditor
          key={f.key}
          value={v}
          onChange={(list) => set(f.key, list)}
        />
      );
    const instants = f.type === 'datetime-local' ? wallInstants(v, f.zone) : [];
    const props = {
      name: f.key,
      id,
      type: f.type,
      value: v,
      onChange: (e) => set(f.key, e.target.value),
      required: f.required,
      min: f.min,
      max: f.max,
      step: f.step ?? (f.type === 'number' ? 'any' : undefined),
      placeholder: f.placeholderByKind?.[values.kind] ?? f.placeholder,
      autoComplete: f.autoComplete,
      inputMode:
        f.type === 'number'
          ? f.step === 1
            ? 'numeric'
            : 'decimal'
          : undefined,
      enterKeyHint: f.enterKeyHint,
      disabled: f.disabled,
    };
    return (
      <label key={f.key} htmlFor={id} className="community-field field">
        <span className={f.pixelIcon ? 'field-sprite-label' : undefined}>
          {f.pixelIcon && <PixelIcon name={f.pixelIcon(values)} size={22} />}
          {label}
          {f.required && <i aria-hidden="true"> *</i>}
        </span>
        {f.type === 'select' ? (
          <ChoiceSelect
            aria-label={label}
            id={id}
            name={f.key}
            value={v}
            onChange={props.onChange}
            required={f.required}
            disabled={f.disabled}
          >
            {!f.required && <option value="">未选择</option>}
            {f.required && (!f.options?.length || f.placeholder) && (
              <option value="" disabled>
                {f.options?.length ? f.placeholder : '请先添加可选对象'}
              </option>
            )}
            {f.options?.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </ChoiceSelect>
        ) : f.type === 'textarea' ? (
          <textarea {...props} rows={3} maxLength={f.normalizeText ? undefined : f.maxLength || 4000}
            onChange={e=>set(f.key, f.normalizeText && !e.nativeEvent.isComposing ? f.normalizeText(e.target.value) : e.target.value)}
            onCompositionEnd={f.normalizeText ? e=>set(f.key,f.normalizeText(e.currentTarget.value)) : undefined}/>
        ) : f.type === 'check' ? (
          <input
            id={id}
            type="checkbox"
            name={f.key}
            checked={!!v}
            onChange={(e) => set(f.key, e.target.checked)}
          />
        ) : (
          <input {...props} maxLength={f.maxLength} />
        )}
        {f.type === 'datetime-local' && (
          <small>
            档案时区 ·{' '}
            {f.zone || Intl.DateTimeFormat().resolvedOptions().timeZone}
          </small>
        )}
        {instants.length > 1 && (
          <ChoiceSelect
            aria-label={f.label + '重复时刻'}
            value={
              instants.includes(values[f.key + 'Offset'])
                ? values[f.key + 'Offset']
                : instants.find(
                    (iso) =>
                      f.original &&
                      iso.slice(0, 16) === f.original.slice(0, 16),
                  ) || instants[0]
            }
            onChange={(e) => set(f.key + 'Offset', e.target.value)}
          >
            {instants.map((iso, i) => (
              <option key={iso} value={iso}>
                {i === 0 ? '第一次' : '第二次'} ·{' '}
                {new Intl.DateTimeFormat('zh-CN', {
                  timeZone: f.zone,
                  hour: '2-digit',
                  minute: '2-digit',
                  timeZoneName: 'shortOffset',
                }).format(new Date(iso))}
              </option>
            ))}
          </ChoiceSelect>
        )}
        {f.hint && <small>{f.hint}</small>}
      </label>
    );
  });
}
function fieldDefaults(fields, initial = {}) {
  return Object.fromEntries(
    fields.map((f) => [
      f.key,
      initial[f.key] ??
        f.value ??
        (f.type === 'select' && f.required ? f.options?.[0]?.[0] : '') ??
        '',
    ]),
  );
}
export function makeBody(fields, values) {
  const out = {};
  for (const f of fields) {
    if (f.when && !f.when(values)) continue;
    const v = values[f.key];
    if (f.required && typeof v === 'string' && !v.trim())
      throw Error('请填写' + (f.labelByKind?.[values.kind] || f.label) + '。');
    if (v === '' || v == null) continue;
    out[f.key] =
      f.type === 'number'
        ? Number(v)
        : f.type === 'datetime-local'
          ? resolveWallTime(v, f.zone, values[f.key + 'Offset'], f.original)
          : typeof v === 'string'
            ? v.trim()
            : v;
  }
  return out;
}
export function Modal({ title, onClose, children, busy = false, className = '', initialFocus, returnFocusFallback, renderHeader, onBackdropClose, ...dialogEvents }) {
  const dialog = useRef(null),
    titleId = useId();
  useEffect(() => {
    const e = dialog.current,
      prior = document.activeElement;
    const fallback = returnFocusFallback?.(prior);
    e.showModal();
    if (initialFocus) e.querySelector(initialFocus)?.focus({ preventScroll: true });
    document.body.classList.add('modal-open');
    return () => {
      e.close();
      if (!document.querySelector('dialog[open]'))
        document.body.classList.remove('modal-open');
      prior?.focus?.({ preventScroll: true });
      if (fallback) requestAnimationFrame(() => {
        if (document.activeElement === document.body) fallback()?.focus({ preventScroll: true });
      });
    };
  }, []);
  function cycleTab(event) {
    if (event.key !== 'Tab' || event.ctrlKey || event.metaKey) return;
    const modal = event.currentTarget;
    const controls = Array.from(modal.querySelectorAll(
      'button, input, select, textarea, a[href], summary, [tabindex]',
    )).filter(el => el.tabIndex >= 0 && !el.matches(':disabled') &&
      !el.closest('[inert]') && el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
    const first = controls[0], last = controls.at(-1);
    const active = document.activeElement;
    if (!first || active === modal || active === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }
  return (
    <dialog
      {...dialogEvents}
      className={'player-dialog ' + className}
      ref={dialog}
      aria-labelledby={titleId}
      onKeyDown={cycleTab}
      onClick={event => {
        if (!onBackdropClose || busy || event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) onBackdropClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      {renderHeader ? renderHeader(titleId) : <div className="sheet-heading">
        <h2 id={titleId}>{title}</h2>
        <button
          className="community-icon-button close"
          aria-label="关闭"
          type="button"
          disabled={busy}
          onClick={onClose}
        >
          <Icon name="close" size={20}/>
        </button>
      </div>}
      {children}
    </dialog>
  );
}
// Drafts live in this page only. Each key belongs to one identity, action and record revision.
export const formDrafts = new Map();
export function clearFormDrafts() {
  formDrafts.clear();
}
export function rememberDraft(key, draft) {
  if (!key) return;
  formDrafts.delete(key);
  formDrafts.set(key, draft);
  if (formDrafts.size > 24) formDrafts.delete(formDrafts.keys().next().value);
}
export function TaskSource({ id }) {
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState(undefined);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    request(playerPath + 'shadow/task-source?id=' + encodeURIComponent(id), undefined, undefined, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setSource(result.source); })
      .catch(e => { if (!controller.signal.aborted && !e.sessionChanged) setError(e.message); });
    return () => controller.abort();
  }, [open, id]);
  return (
    <details onToggle={e => {
      const expanded = e.currentTarget.open;
      setSource(undefined);
      setError('');
      setOpen(expanded);
    }}>
      <summary>查看计划来源</summary>
      {open && (error ? <p role="alert">{error}</p> : source === undefined ? <p role="status">正在读取…</p> :
        source ? <><small>{source.kind === 'job' ? '后台委托' : 'Shadow 对话'} · 原文第 {source.version} 版</small>
          {source.voiceSource && <small>此消息含录音输入 · {source.voiceSource.model}</small>}
          <p>{source.text}</p></> : <p>没有可读取的来源原文。</p>)}
    </details>
  );
}

export function EntryForm({ spec, write, complete, onClose }) {
  const fields = spec.fields || [];
  const [defaults] = useState(() => fieldDefaults(fields, spec.initial));
  const [restored, setRestored] = useState(() => formDrafts.get(spec.draftKey));
  const [values, setValues] = useState(() => ({
    ...defaults,
    ...restored?.values,
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const retry = useRef(restored?.attempt || null);
  const sending = useRef(false);
  const errorNode = useRef(null);

  useEffect(() => {
    if (error) errorNode.current?.focus();
  }, [error]);

  function set(key, value) {
    const next = { ...values, [key]: value };
    setValues(next);
    setError('');
    if (spec.draftKey) {
      if (JSON.stringify(next) === JSON.stringify(defaults) && !retry.current)
        formDrafts.delete(spec.draftKey);
      else
        rememberDraft(spec.draftKey, { values: next, attempt: retry.current });
    }
  }
  function discardDraft() {
    formDrafts.delete(spec.draftKey);
    retry.current = null;
    setRestored(null);
    setValues(defaults);
    setError('');
  }
  async function submit(e) {
    e.preventDefault();
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      const base = makeBody(fields, values);
      const sign = JSON.stringify(base);
      if (retry.current?.sign !== sign) {
        retry.current = {
          sign,
          key: newKey(),
          body: spec.map ? spec.map(base) : base,
        };
      }
      rememberDraft(spec.draftKey, { values, attempt: retry.current });
      const result = await write(
        spec.route,
        retry.current.body,
        retry.current.key,
      );
      formDrafts.delete(spec.draftKey);
      await complete(result);
    } catch (e) {
      setError(e.message);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  function revealInvalid(e) {
    const collapsed = e.target.closest('details:not([open])');
    if (collapsed) collapsed.open = true;
  }
  return (
    <Modal title={spec.title} onClose={onClose} busy={busy}>
      <form onSubmit={submit} onInvalidCapture={revealInvalid} aria-busy={busy}>
        {spec.hint && <p className="hint">{spec.hint}</p>}
        <fieldset className="entry-fields" disabled={busy}>
          {restored && (
            <div className="draft-restore">
              <small role="status">已恢复刚才填写的草稿。</small>
              <Button kind="small" onClick={discardDraft}>
                舍弃草稿
              </Button>
            </div>
          )}
          <Fields
            fields={fields.filter((f) => !f.advanced)}
            values={values}
            set={set}
          />
          {fields.some((f) => f.advanced) && (
            <details className="advanced">
              <summary>{spec.detailsLabel || '补充明细'}</summary>
              <Fields
                fields={fields.filter((f) => f.advanced)}
                values={values}
                set={set}
              />
            </details>
          )}
        </fieldset>
        {error && (
          <p className="error" role="alert" ref={errorNode} tabIndex={-1}>
            {error}
          </p>
        )}
        <Button type="submit" kind="primary wide" disabled={busy}>
          {busy
            ? spec.submit
              ? '正在处理…'
              : '保存中…'
            : spec.submit || '保存'}
        </Button>
      </form>
    </Modal>
  );
}
