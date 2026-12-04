import { createContext, useContext, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';
import { useShadowVoice } from './useShadowVoice';
import VoiceRecordingPanel from './VoiceRecordingPanel';
import { enableFocusAlarmSound } from './Focus';

export const PageBackHost = createContext(null);
export const PageToolHost = createContext(null);

// Page actions can be placed in the app header or the mobile page toolbar.
export function PageTool({children}) {
  const host = useContext(PageToolHost);
  return host ? createPortal(children, host) : children;
}

export function HeaderSearchButton({label, expanded, onClick, buttonRef}) {
  const name = expanded ? '收起搜索' : label;
  return <PageTool><button type="button" className="icon-button top-settings" ref={buttonRef}
    aria-label={name} title={name} aria-expanded={expanded} onClick={onClick}>
    <Icon name="search" size={26}/>
  </button></PageTool>;
}

export function PageBack({label, onClick, disabled, accessibleLabel, className = ''}) {
  return <button type="button" className={'page-back ' + className} disabled={disabled}
    onClick={onClick} aria-label={accessibleLabel || '返回' + label}>
    <Icon name="back" size={22}/><span>{label}</span>
  </button>;
}

export function DetailBack(props) {
  const host = useContext(PageBackHost);
  const button = <PageBack {...props} className={'detail-back ' + (props.className || '')}/>;
  return host ? createPortal(button, host) : button;
}

export function PageVoice({ owner, disabled, desk, onText }) {
  const draft = useSyncExternalStore(desk.subscribe, () => desk.get(null));
  const unavailable = disabled || Boolean(draft.busy || draft.voiceAddition);
  const voice = useShadowVoice({ owner:owner || 'guest', disabled:unavailable,
    getDraft:() => desk.get(null).text, onText, onSendGesture:owner ? enableFocusAlarmSound : undefined });
  return <>
    <button type="button" className="page-action" aria-label="录音" title="录音" aria-haspopup="dialog"
      disabled={unavailable} onClick={voice.start}><Icon name="shadow-voice" size={22}/></button>
    {voice.panel && <VoiceRecordingPanel {...voice.panel}/>}
  </>;
}
