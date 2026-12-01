import { Children, isValidElement, useMemo, useRef, useState } from 'react';
import { Select } from '@base-ui/react/select';
import { Icon } from './icons';
import './choice-select.css';

function textOf(children) {
  return Children.toArray(children).map(child =>
    isValidElement(child) ? textOf(child.props.children) : String(child),
  ).join('');
}

function optionItems(children, groupDisabled = false) {
  return Children.toArray(children).filter(isValidElement).map(child => {
    const props = child.props;
    if (child.type === 'optgroup') {
      return { group: props.label, items: optionItems(props.children, props.disabled) };
    }
    const text = textOf(props.children);
    return {
      value: String(props.value ?? text),
      label: props.label ?? text,
      description: props['data-description'],
      disabled: groupDisabled || props.disabled,
    };
  });
}

function MenuItem({ item }) {
  return (
    <Select.Item
      className="choice-option"
      value={item.value}
      label={item.label}
      disabled={item.disabled}
      aria-label={item.label}
      aria-description={item.description}
    >
      <span className="choice-option-copy">
        <Select.ItemText>{item.label}</Select.ItemText>
        {item.description && <small>{item.description}</small>}
      </span>
      <Select.ItemIndicator className="choice-check">
        <svg aria-hidden="true" viewBox="0 0 18 18" width="18" height="18" fill="none">
          <path d="m3.5 9 3.6 3.6 7.4-7.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </Select.ItemIndicator>
    </Select.Item>
  );
}

export default function ChoiceSelect({
  value, onChange, children, name, id, required, disabled, form, autoComplete,
  className = '', variant = 'field', ...triggerProps
}) {
  const items = useMemo(() => optionItems(children), [children]);
  const options = useMemo(() => items.flatMap(item => item.items || item), [items]);
  const stringValue = String(value ?? '');
  const selected = options.find(item => item.value === stringValue) ?? options.find(item => !item.disabled);
  const trigger = useRef(null);
  const actions = useRef(null);
  const leavingWithTab = useRef(false);
  const [portalContainer, setPortalContainer] = useState();
  const inline = variant === 'inline';

  function changeSelection(next) {
    if (trigger.current?.matches(':disabled')) return;
    // Present the same string value as a native single-select to the existing forms.
    const target = { id, name, value: next ?? '' };
    onChange?.({ target, currentTarget: target });
  }

  function leaveOnTab(event) {
    if (event.key !== 'Tab' || trigger.current?.getAttribute('aria-expanded') !== 'true') return;
    // Let the browser advance from the field's place in the form, including Shift+Tab.
    leavingWithTab.current = true;
    trigger.current.focus({ preventScroll: true });
    actions.current?.close();
  }

  return (
    <Select.Root
      actionsRef={actions}
      id={id}
      name={name}
      form={form}
      required={required}
      disabled={disabled}
      autoComplete={autoComplete}
      value={selected?.value ?? ''}
      items={options}
      modal={false}
      onValueChange={changeSelection}
      onOpenChange={(open, details) => {
        if (!open) return;
        if (trigger.current?.matches(':disabled')) return details.cancel();
        leavingWithTab.current = false;
        // A native modal dialog makes all portals outside it inert.
        setPortalContainer(trigger.current?.closest('dialog') || undefined);
      }}
    >
      <Select.Trigger
        {...triggerProps}
        ref={trigger}
        onKeyDownCapture={leaveOnTab}
        className={['choice-trigger', inline && 'choice-trigger--inline', className].filter(Boolean).join(' ')}
      >
        <span className="choice-value">{selected?.label ?? '暂无选项'}</span>
        <Select.Icon className="choice-chevron"><Icon name="down" size={14} /></Select.Icon>
      </Select.Trigger>
      <Select.Portal container={portalContainer}>
        <Select.Positioner className={'choice-positioner' + (inline ? ' choice-positioner--inline' : '')}
          positionMethod="fixed" align="start" sideOffset={6} collisionPadding={8} alignItemWithTrigger={false}>
          <Select.Popup className="choice-popup" onKeyDownCapture={leaveOnTab} finalFocus={() => !leavingWithTab.current}>
            <Select.List className="choice-list" aria-label={triggerProps['aria-label']}>
              {items.map(item => item.items ? (
                <Select.Group key={item.group} className="choice-group">
                  <Select.GroupLabel className="choice-group-name">{item.group}</Select.GroupLabel>
                  {item.items.map(option => <MenuItem key={option.value} item={option} />)}
                </Select.Group>
              ) : <MenuItem key={item.value} item={item} />)}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
