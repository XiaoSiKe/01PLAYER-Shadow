import { Icon } from './icons';

export default function TaskAddMenu({ disabled, login, onSchedule, onTodo, view }) {
  const schedule = view !== 'pending';
  const label = schedule ? '新建日程' : '新建待办';
  return <button type="button" className="icon-button top-settings" aria-label={label} title={label}
    disabled={disabled} onClick={()=>login ? login() : (schedule ? onSchedule : onTodo)()}><Icon name="plus" size={26}/></button>;
}
