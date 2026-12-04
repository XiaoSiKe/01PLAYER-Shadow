import { normalPriority, priorityLabels } from '../shared/task-priority';

export function PriorityChoices({value, onChange, label = '优先级'}) {
  return <fieldset className="task-choice-group"><legend>{label}</legend>
    <div className="task-choice-buttons">{priorityLabels.map((text, rank) =>
      <button type="button" key={rank} aria-pressed={(Number(value) === 0 ? 0 : normalPriority) === rank}
        onClick={()=>onChange(rank)}>{text}</button>)}</div>
  </fieldset>;
}
