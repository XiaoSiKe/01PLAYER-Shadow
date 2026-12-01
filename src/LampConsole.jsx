import {useState} from 'react';
import {Button, Heading, Panel} from './kit';

export const sceneNames = {focus:'专注读写',relax:'睡前放松',night:'夜间照明',off:'关闭',manual:'手动'};
const statuses = {pending:'待领取',delivered:'已领取，待回报',acknowledged:'已执行',expired:'已过期',superseded:'已被新指令替代',revoked:'已撤回'};

export default function LampConsole({state,run,busy}) {
  const [scene,setScene]=useState('focus');
  const [lux,setLux]=useState(String(state.device?.telemetry?.lux ?? 120));
  const [brightness,setBrightness]=useState('35');
  const [temperature,setTemperature]=useState('3000');
  const device=state.device;
  const action=(route,fields={})=>run('lamp/'+route,device ? {deviceId:device.id,...fields} : fields);
  const cmd=state.commands[0];
  const active=cmd && ['pending','delivered'].includes(cmd.status);
  const canControl=device?.grants.control && !busy;
  const paired=Boolean(device?.link?.paired);
  return <section aria-label="虚拟台灯" className="lamp-section">
    <Heading title="虚拟台灯" />
    {!device ? <>
      <p>在这台 Shadow 上模拟环境光、调光和设备回执。</p>
      <Button disabled={busy} onClick={()=>action('bind')}>绑定虚拟台灯</Button>
    </> : <>
      <div className="lamp-readings">
        <div><small>设备回报</small><strong>{device.reported ? sceneNames[device.reported.scene] : '尚无回执'}</strong>
        {device.reported && <small>{device.reported.brightness}% · {device.reported.colorTemperatureK} K</small>}</div>
        <div><small>模拟环境光</small><strong>{device.telemetry ? device.telemetry.lux+' lx' : '未读到'}</strong></div>
      </div>
      <div className="lamp-consents">
        {Object.entries({telemetry:'允许读取模拟环境光',control:'允许下发灯光指令'}).map(([key,label])=>
          <label key={key}><input type="checkbox" checked={device.grants[key]} disabled={busy}
            onChange={e=>action('grants',{[key]:e.target.checked})}/>{label}</label>)}
      </div>
      {device.grants.telemetry && <form className="lamp-controls" onSubmit={e=>{e.preventDefault();action('telemetry',{source:'simulator',lux:Number(lux),observedAt:new Date().toISOString()});}}>
        <label>下次上报的环境照度（lx）<input type="number" min="0" max="200000" step="any" required value={lux} onChange={e=>setLux(e.target.value)}/></label>
        <Button type="submit" disabled={busy}>上报模拟读数</Button>
      </form>}
      <div className="lamp-controls"><label>预演场景<select value={scene} onChange={e=>setScene(e.target.value)}>
        {state.scenes.map(s=><option value={s} key={s}>{sceneNames[s]}</option>)}</select></label>
        <Button disabled={!canControl || device.manualOverride} onClick={()=>action('scene',{scene})}>发送场景</Button></div>
      {cmd && <div className="lamp-receipt" aria-live="polite">
        <strong>{sceneNames[cmd.scene]} · {statuses[cmd.status]}</strong>
        <p>目标 {cmd.brightness}% · {cmd.colorTemperatureK} K{cmd.basis?.kind==='ambient' && cmd.basis.lux!=null ? '，参考模拟环境光 '+cmd.basis.lux+' lx' : ''}</p>
        {active && !paired && <Button disabled={!canControl} onClick={()=>action('ack',{id:cmd.id,source:'simulator'})}>模拟设备执行并回报</Button>}
      </div>}
      {device.manualOverride && !paired && <p role="status">手动控制中。<button className="text-action" disabled={busy || !device.grants.control} onClick={()=>action('resume')}>恢复场景控制</button></p>}
      <Panel label={paired ? "设备控制与解绑" : "手动调光与解绑"}>
        {paired ? <p>请在独立设备上手动调光或恢复场景控制。</p> : <form className="lamp-controls" onSubmit={e=>{e.preventDefault();action('manual',{brightness:Number(brightness),colorTemperatureK:Number(temperature)});}}>
          <label>亮度（%）<input type="number" min="0" max="100" required value={brightness} onChange={e=>setBrightness(e.target.value)}/></label>
          <label>色温（K）<input type="number" min="2700" max="6500" required value={temperature} onChange={e=>setTemperature(e.target.value)}/></label>
          <Button type="submit" disabled={!canControl}>手动接管</Button>
        </form>}
        <p>解绑会清除这台虚拟灯的读数、指令和回执。</p>
        <Button disabled={busy} onClick={()=>action('unbind')}>解绑并清除设备记录</Button>
      </Panel>
    </>}
  </section>;
}
