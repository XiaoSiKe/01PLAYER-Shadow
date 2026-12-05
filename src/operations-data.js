import { calendarText } from './calendar-labels';
import { useCallback, useEffect, useRef, useState } from 'react';
import { playerPath, request } from './api';

export const opsRequest = (path, owner, body, signal, key) => request(playerPath + 'ops/' + path, body, key,
  {expectedIdentity: owner, signal});

export const opsDate = (value, short = false) => {
  if (!value || !Number.isFinite(Date.parse(value))) return '—';
  return calendarText(new Intl.DateTimeFormat('zh-CN',{...(short ? {} : {year:'numeric'}),month:'long',day:'2-digit',hour:'2-digit',minute:'2-digit',
    ...(short ? {} : {second:'2-digit'}),hour12:false}).format(new Date(value)));
};
export const formatNumber = (n, precision = 1) => Number.isFinite(n)
  ? n.toLocaleString('zh-CN',{maximumFractionDigits:precision}) : '—';
export const unit = (n, suffix, precision) => Number.isFinite(n) ? formatNumber(n,precision) + suffix : '未采集';
export function bytes(n) {
  if (!Number.isFinite(n)) return '未采集';
  const units = ['B','KiB','MiB','GiB','TiB'];
  let size = n, i=0;
  while (size >= 1024 && i < units.length-1) { size /= 1024; i++; }
  return formatNumber(size) + ' ' + units[i];
}
export function duration(seconds) {
  if (!Number.isFinite(seconds)) return '未采集';
  const minutes = Math.floor(seconds/60);
  if (minutes < 1) return Math.floor(seconds) + ' 秒';
  if (minutes < 60) return minutes + ' 分钟';
  const hours = Math.floor(minutes/60);
  return hours >= 24 ? Math.floor(hours/24) + ' 天 ' + (hours%24) + ' 小时' : hours + ' 小时 ' + (minutes%60) + ' 分钟';
}
export function usedPercent(total, available) {
  return Number.isFinite(total) && total > 0 && Number.isFinite(available)
    ? Math.max(0,Math.min(100,(total-available)*100/total)) : null;
}
export const scanStates = {running:'检查中',completed:'检查完成',partial:'部分失败',blocked:'检查受阻',failed:'检查失败',
  timed_out:'检查超时',interrupted:'检查中断'};
export const triggers = {manual:'手动',scheduled:'定时',import:'导入'};
export const categoryNames = {service:'服务',health:'健康',updates:'更新',api:'接口',business:'业务'};
export const levelNames = {info:'信息',warn:'警告',error:'错误'};

// Only the checked account can use this resource. An obsolete filter or an aborted request cannot publish a result.
export function useOpsResource(path, scope, revision) {
  const {owner,deny}=scope;
  const [state,setState]=useState(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const controller=useRef(null);
  const generation=useRef(0);
  const failedPage=useRef(null);
  const read=useCallback(async before=>{
    if (!path) return;
    const serial=++generation.current;
    controller.current?.abort();
    const abort=new AbortController();
    controller.current=abort;
    failedPage.current=null;
    setError('');setLoading(true);
    try {
      const url=before == null ? path : path + (path.includes('?') ? '&' : '?') + 'before=' + encodeURIComponent(before);
      const data=await opsRequest(url,owner,undefined,abort.signal);
      if (serial !== generation.current || abort.signal.aborted) return;
      setState(previous=>{
        if (before == null || previous?.path !== path) return {path,data};
        const ids=new Set(previous.data.items.map(item=>item.rowId ?? item.id));
        const items=[...previous.data.items,...data.items.filter(item=>!ids.has(item.rowId ?? item.id))];
        return {path,data:{...data,items}};
      });
    } catch(e) {
      if (serial !== generation.current || abort.signal.aborted || e.sessionChanged) return;
      if (e.status === 401 || e.status === 403) {setState(null);deny(e.status);}
      else {
        failedPage.current={path,before};
        setError(e.message || '运营服务暂不可达。');
      }
    } finally {
      if (serial === generation.current && !abort.signal.aborted) setLoading(false);
    }
  },[path,owner,deny]);
  useEffect(()=>{
    if (path) void read();
    return ()=>{generation.current++;controller.current?.abort();};
  },[read,path,revision]);
  const data=path && state?.path === path ? state.data : null;
  return {data,error,loading,more:()=>{if (data?.nextBefore != null && !loading) void read(data.nextBefore);},retry:()=>void read(failedPage.current?.path===path ? failedPage.current.before : undefined)};
}
