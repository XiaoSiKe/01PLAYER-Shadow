import { wallTime } from './api';

// A short meeting still needs a readable hit target. Include that minimum
// when allocating columns so adjacent/overlapping meetings never cover a title.
function hourLayout(plans,date,zone) {
  const minute = value => {
    const local=wallTime(value,zone);
    if (local.slice(0,10)<date) return 0;
    if (local.slice(0,10)>date) return 1440;
    return Number(local.slice(11,13))*60 + Number(local.slice(14,16));
  };
  const slots=plans.map(plan=>{
    if (plan.plannedTime) {
      const [hour, minutes] = plan.plannedTime.split(':').map(Number);
      const start = hour * 60 + minutes;
      return {plan, start, end:start + 48};
    }
    const start=minute(plan.startsAt);
    return {plan,start,end:Math.max(start+48,minute(plan.endsAt))};
  }).sort((a,b)=>a.start-b.start || b.end-a.end);
  let group=[], ends=[], until=0;
  const closeGroup=()=>{for(const slot of group) slot.columns=ends.length;group=[];ends=[];};
  for(const slot of slots) {
    if(slot.start>=until) closeGroup();
    let lane=ends.findIndex(end=>end<=slot.start);
    if(lane===-1) lane=ends.length;
    ends[lane]=slot.end;slot.lane=lane;group.push(slot);
    until=Math.max(...ends);
  }
  closeGroup();
  return slots;
}

export function PlanHours({plans,date,zone,renderRow}) {
  const slots=hourLayout(plans,date,zone);
  if (!slots.length) return null;
  const first=Math.max(0,Math.floor(slots[0].start/60)-1);
  const end=Math.ceil(Math.max(...slots.map(slot=>slot.end))/60);
  return <div className="plan-hours" style={{height:(end-first)*60}} aria-label="按时间查看计划">
    {Array.from({length:end-first},(_,i)=><div className="plan-hour-line" key={i} style={{top:i*60}}>
      <time>{String((first+i)%24).padStart(2,'0')}:00</time></div>)}
    <ul className="plan-hour-entries">{slots.map(({plan,start,end:finish,lane,columns})=>renderRow(plan,{
      top:start-first*60,height:finish-start,left:lane/columns*100+'%',width:100/columns+'%'
    }))}</ul>
  </div>;
}
