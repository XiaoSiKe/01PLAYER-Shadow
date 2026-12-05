import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from './icons';

export default function TaskAddMenu({ disabled, login, onCreate, onImport }) {
  const [expanded, setExpanded] = useState(false);
  const host = useRef(null), trigger = useRef(null), panel = useRef(null);
  const panelId = useId();
  useEffect(() => {
    if (!expanded) return;
    panel.current?.querySelector('button')?.focus();
    const outside = event => { if (!host.current?.contains(event.target)) setExpanded(false); };
    const escape = event => {
      if (event.key === 'Escape') { setExpanded(false); trigger.current?.focus(); }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [expanded]);
  function choose(action) { setExpanded(false); action(); }
  return <div className="task-add-wrap" ref={host} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
  }}>
    <button type="button" className="icon-button top-settings" aria-label="添加计划" title="添加计划"
      aria-expanded={expanded} aria-controls={panelId} ref={trigger} disabled={disabled}
      onClick={() => login ? login() : setExpanded(value => !value)}><Icon name="plus" size={26}/></button>
    {expanded && <div className="task-add-panel" role="group" aria-label="添加内容" id={panelId} ref={panel}>
      <button type="button" onClick={() => choose(onCreate)}><Icon name="write"/>新建计划</button>
      <button type="button" onClick={() => choose(onImport)}><Icon name="calendar"/>添加课表</button>
    </div>}
  </div>;
}
