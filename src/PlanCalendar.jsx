import { Fragment, useRef } from 'react';
import { adjacentDay, isCalendarDay } from '../shared/calendar-week';
import { monthName } from './calendar-labels';

export function PlanCalendar({current,today,onPick,renderWeek}) {
  const month = current.slice(0,7), first = month + '-01';
  const start = new Date(first), end = new Date(first);
  end.setUTCMonth(end.getUTCMonth()+1);
  const count = (end-start)/86400000;
  const swipe = useRef(null), dragged = useRef(false);
  function chooseMonth(value) {
    if (!/^\d{4}-\d{2}$/.test(value)) return;
    const firstDay = value + '-01';
    if (!isCalendarDay(firstDay)) return;
    const lastDay = new Date(firstDay);
    lastDay.setUTCMonth(lastDay.getUTCMonth()+1,0);
    onPick(value + '-' + String(Math.min(Number(current.slice(8)),lastDay.getUTCDate())).padStart(2,'0'));
  }
  function step(delta) {
    const target = new Date(first);
    target.setUTCMonth(target.getUTCMonth()+delta);
    chooseMonth(target.toISOString().slice(0,7));
  }
  return <>
    <label className="calendar-month-title">
      <span>{month.slice(0,4)}年</span><strong>{monthName(first)}</strong>
      <input type="month" aria-label="选择月份" value={month} min="0001-01" max="9999-12"
        onChange={e=>chooseMonth(e.target.value)}/>
    </label>
    <div className="agenda-month-grid" onKeyDown={e=>{
      if (e.key === 'PageUp' || e.key === 'PageDown') { e.preventDefault(); step(e.key === 'PageUp' ? -1 : 1); }
    }} onPointerDown={e=>{dragged.current=false;swipe.current=e.isPrimary ? [e.clientX,e.clientY] : null;}}
      onPointerCancel={()=>{swipe.current=null;}} onPointerUp={e=>{
        const origin=swipe.current; swipe.current=null;
        if (!origin) return;
        const dx=e.clientX-origin[0];
        if (Math.abs(dx)>45 && Math.abs(e.clientY-origin[1])<Math.abs(dx)*.6) {
          dragged.current=true; step(dx<0 ? 1 : -1);
        }
      }} onClickCapture={e=>{if (dragged.current && e.detail) { e.preventDefault(); e.stopPropagation(); }}}>
      {Array.from('日一二三四五六',name=><small key={name}>{name}</small>)}
      {Array.from({length:Math.ceil(count/7)},(_,block)=>{
        const week=adjacentDay(first,block*7), length=Math.min(7,count-block*7);
        const renderDay=(row,loaded)=>{
          const total = row.count + (row.schedules?.length || 0);
          return <button type="button" key={row.date} aria-label={row.date} aria-description={loaded ? total+' 项计划' : undefined}
            style={row.date===first ? {gridColumnStart:start.getUTCDay()+1} : undefined}
            aria-current={row.date===today ? 'date' : undefined} aria-pressed={row.date===current} data-entries={total>0 || undefined}
            onClick={()=>onPick(row.date)}>{Number(row.date.slice(8))}</button>;
        };
        return <Fragment key={week}>{renderWeek ? renderWeek(week,length,current,renderDay) :
          Array.from({length},(_,i)=>renderDay({date:adjacentDay(week,i),count:0},false))}</Fragment>;
      })}
    </div>
  </>;
}

export function TodayArrow({direction,onClick}) {
  return <button type="button" className="agenda-return-today" disabled={!direction} aria-label="回到今天"
    data-direction={direction<0?'up':direction>0?'down':undefined} onClick={onClick}>
    <svg width="25" height="18" viewBox="0 0 25 18" aria-hidden="true">
      <path d="m4 5 8.5 8L21 5" fill="none" stroke="currentColor" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  </button>;
}
