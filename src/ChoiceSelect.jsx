import { useEffect, useRef, useState } from 'react';
import './choice-select.css';

let enhanced;
let loading;
function loadControl() {
  return loading ??= import('./ChoiceSelectControl').then(module => enhanced = module.default)
    .catch(error => { loading = undefined; throw error; });
}

// The native field is usable immediately, including while a slow or failed
// enhancement download is in flight. Never replace a field while it has focus.
export default function ChoiceSelect({ value, onChange, children, variant = 'field', className = '', ...props }) {
  const [Control, setControl] = useState(() => enhanced);
  const [focused, setFocused] = useState(false);
  const native = useRef(null);
  const ready = useRef(null);
  useEffect(() => {
    if (Control) return;
    let active = true;
    loadControl().then(component => {
      if (!active) return;
      ready.current = component;
      if (document.activeElement !== native.current) setControl(() => component);
    }).catch(() => { /* The native field remains fully functional. */ });
    return () => { active = false; };
  }, [Control]);
  if (Control && !focused) return <Control {...props} value={value} onChange={onChange} variant={variant} className={className}>{children}</Control>;
  return <select {...props} ref={native} value={String(value ?? '')} onChange={onChange}
    className={['choice-native', variant === 'inline' && 'choice-native--inline', className].filter(Boolean).join(' ')}
    onFocus={event => { setFocused(true); props.onFocus?.(event); }}
    onBlur={event => {
      props.onBlur?.(event);
      queueMicrotask(() => {
        if (document.activeElement === native.current) return;
        setFocused(false);
        if (ready.current) setControl(() => ready.current);
      });
    }}>{children}</select>;
}
