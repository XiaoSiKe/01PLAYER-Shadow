
// Shared button. kind: '' (secondary) · 'primary' · 'muted' (text) · plus 'small' / 'wide'.
// Other kind words are layout hooks kept as class names. Styles: ui-system.css.
export function Button({ children, kind = '', className = '', type = 'button', ...props }) {
  return (
    <button {...props} type={type} className={['button', kind, className].filter(Boolean).join(' ')}>
      <span className="button-label">{children}</span>
    </button>
  );
}

// A quiet grouped surface: hairline border, no glow or shadow.
export function Frame({ className = '', children }) {
  return <div className={'surface ' + className}>{children}</div>;
}
