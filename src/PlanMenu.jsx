import { useRef, useState } from 'react';
import AgendaTimeline from './AgendaTimeline';
import { planColor, entriesForDay } from './PlanEntry';
import { weekday, dateLabel } from './calendar-labels';
import { PlanCalendar } from './PlanCalendar';
import { Modal } from './kit';

// Rightward opens the month; leftward dismisses it outside the month grid.
export function usePlanSwipe(activate, direction = 1) {
  const start = useRef(null);
  const suppressClick = useRef(false);
  return {
    onPointerDownCapture(event) {
      suppressClick.current = false;
      start.current = null;
      if (!event.isPrimary || event.button !== 0 || event.target.closest('input, textarea')) return;
      if (direction < 0) {
        if (event.target.closest('.agenda-month-grid')) return;
      } else {
        if (event.target.closest('dialog, header, .page-dock, .player-notices')) return;
        if (event.pointerType === 'mouse' && !event.target.closest('.agenda-stream,.agenda-day-pager')) return;
        if (event.target.closest('.task-swipe-row')) {
          if (event.clientX > 36) return;
          event.stopPropagation();
        }
        if (event.target.closest('.agenda-day-pager') && event.clientX > 36) return;
      }
      start.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    },
    onPointerCancel() { start.current = null; },
    onPointerMove(event) {
      const point = start.current;
      if (point?.id !== event.pointerId) return;
      const dx = (event.clientX - point.x) * direction, dy = Math.abs(event.clientY - point.y);
      if ((dy > 12 && dy > Math.abs(dx) * .65) || dx < -12) { start.current = null; return; }
      if (Math.abs(dx) < 14 || dy > Math.abs(dx) * .65) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerUp(event) {
      const point = start.current;
      start.current = null;
      if (point?.id !== event.pointerId) return;
      const dx = (event.clientX - point.x) * direction;
      if (dx >= 54 && Math.abs(event.clientY - point.y) < Math.abs(dx) * .6) {
        suppressClick.current = true;
        activate();
      }
    },
    onClickCapture(event) {
      if (suppressClick.current && event.detail) {
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }
    },
  };
}

export default function PlanMenu({ close, current, today, onPick, onPreview, renderWeek, renderSummary }) {
  const [selectedDay, selectDay] = useState(current);
  function choose(date) { selectDay(date); onPreview(date); }
  function dismiss() { onPreview(selectedDay); close(); }
  const dismissSwipe = usePlanSwipe(dismiss, -1);
  function chooseFromRail(date) {
    if (date === selectedDay) dismiss();
    else choose(date);
  }
  const railWeek = (week,length,cursor) => {
    const renderDay = row => <button type="button" className="rail-day" key={row.date} data-date={row.date}
      aria-label={dateLabel(row.date,true)} aria-pressed={cursor === row.date} aria-description={selectedDay === row.date ? '收起月历' : undefined} onClick={() => chooseFromRail(row.date)}>
      <span><small>{weekday(row.date)}</small><strong>{Number(row.date.slice(8))}</strong></span>
      <i aria-hidden="true">{entriesForDay(row).slice(0,3).map(item => <b key={item.id} data-color={planColor(item)}/>)}</i>
    </button>;
    return renderWeek ? renderWeek(week,length,cursor,renderDay) :
      Array.from({length}, (_,i) => renderDay({date:new Date(Date.parse(week)+i*86400000).toISOString().slice(0,10)}));
  };
  return <Modal title="计划菜单" className="plan-menu" onClose={dismiss} onBackdropClose={dismiss} {...dismissSwipe}
    renderHeader={id => <h2 className="task-sr" id={id}>计划菜单</h2>}>
    <div className="plan-menu-body">
      <PlanCalendar current={selectedDay} today={today} renderWeek={renderWeek} onPick={choose}/>
      {renderSummary(selectedDay, () => onPick(selectedDay))}
    </div>
    <AgendaTimeline rail start={current} today={today} visible alignDate={selectedDay} onChoose={chooseFromRail} onJump={choose}
      renderWeek={railWeek} onBrowse={selectDay} onRest={onPreview}/>
  </Modal>;
}
