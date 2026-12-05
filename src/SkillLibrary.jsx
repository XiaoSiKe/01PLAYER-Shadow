import { useEffect, useRef, useState } from 'react';
import { Button, Modal } from './kit';
import { PageTool } from './PageTools';
import { Icon } from './icons';
import { librarySkills } from '../shared/shadow-preferences';
import { parseSkillFile, recommendedSkills, skillDescriptionLimit } from '../shared/shadow-skill-library';
import './skill-library.css';

const files = import.meta.glob('../shared/skills/*/SKILL.md', { eager:true, query:'?raw', import:'default' });
const community = recommendedSkills.map(({id,brief}) => {
  const raw = files[`../shared/skills/${id}/SKILL.md`];
  return { ...parseSkillFile(raw,'SKILL.md'), summary:brief, download:'data:text/markdown;charset=utf-8,'+encodeURIComponent(raw) };
});
const marks = { '今日安排':'calendar', '找笔记':'book', '回看决定':'branch', '毛选方法':'flag',
  '哲学决策':'branch','主动学习':'growth','主线复盘':'chart','今日行动规划':'calendar','专注阅读复盘':'book','每周行动回顾':'chart' };

function recommendation(item) {
  return community.find(source=>source.name===item.name && source.prompt===item.prompt);
}

function skillTitle(item) {
  return item.originalName || item.method ||
    recommendation(item)?.originalName || item.name;
}

function sourceOf(item) {
  if (item.builtin) return '官方内置';
  return recommendation(item) ? '官方推荐' : '个人技能';
}
function SkillMark({name}) {
  const icon = marks[name] || 'write';
  return <span className={'skill-mark skill-mark-'+icon}><Icon name={icon} size={21}/></span>;
}

export default function SkillLibrary({page, skillId, s, session, login, go, write, reload, askShadow}) {
  const prefs = s.shadow;
  const skills = prefs?.skills || [];
  const disabled = prefs?.disabledSkills || [];
  const items = librarySkills(skills, disabled);
  const item = items.find(row=>row.id===skillId);
  const [menu,setMenu] = useState(false), [draft,setDraft] = useState(null), [deleting,setDeleting] = useState(false);
  const [busy,setBusy] = useState(false), [info,setInfo] = useState('');
  const [pendingToggle,setPendingToggle] = useState(null);
  const enabled = item && (pendingToggle?.id === item.id ? pendingToggle.enabled : item.enabled);
  const menuHost = useRef(null), menuButton = useRef(null), picker = useRef(null), pending = useRef(false);
  useEffect(()=>{
    if (!menu) return;
    const outside = event=>{if (!menuHost.current?.contains(event.target)) setMenu(false);};
    const escape = event=>{if (event.key==='Escape') {setMenu(false);menuButton.current?.focus();}};
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
  },[menu]);
  function edit(value) {
    setMenu(false);setInfo('');
    if (!session) return login();
    const originalName = value && (value.originalName || recommendation(value)?.originalName);
    setDraft({originalName, commandName:value?.name, name:originalName || value?.name || '', prompt:value?.prompt || '',
      description:value?.description || '', original:value?.id, revision:prefs.revision});
  }
  async function save(patch, message, revision=prefs.revision) {
    if (pending.current) return false;
    pending.current=true;setBusy(true);setInfo('');
    try {
      await write('shadow/preferences',{revision,patch});
      await reload();setInfo(message);return true;
    } catch(error) {
      if (error.status===409) await reload().catch(()=>{});
      if (!error.sessionChanged) setInfo(error.status===409 ? '技能已在别处更新，请重新打开后核对。' : error.message);
      return false;
    } finally {pending.current=false;setBusy(false);}
  }
  async function toggleSkill(nextEnabled) {
    setPendingToggle({id:item.id,enabled:nextEnabled});
    try {
      await save({disabledSkills:nextEnabled ? disabled.filter(id=>id!==item.id) : [...disabled,item.id]}, '技能状态已更新。');
    } finally {setPendingToggle(null);}
  }
  async function submit(event) {
    event.preventDefault();
    const displayName = draft.name.trim();
    const keepsOriginal = Boolean(draft.originalName && draft.originalName === displayName);
    const name = keepsOriginal ? draft.commandName : displayName;
    const prompt=draft.prompt.trim(), description=draft.description.trim();
    if (!name || !prompt || items.some(row=>row.id!==draft.original && (row.name.toLowerCase()===name.toLowerCase() || skillTitle(row).toLowerCase()===displayName.toLowerCase())))
      return setInfo('请填写不重复的技能名和指令。');
    const value={name,prompt,description,...(draft.originalName && {originalName:keepsOriginal ? displayName : ''})};
    const next=draft.original ? skills.map(row=>'custom:'+row.name===draft.original ? value : row) : [...skills,value];
    const nextDisabled=disabled.map(key=>key===draft.original ? 'custom:'+name : key);
    if (await save({skills:next,disabledSkills:nextDisabled},'技能已保存。',draft.revision)) {
      setDraft(null);go('settings-skill-detail',{skillId:'custom:'+name,replace:page==='settings-skill-detail'});
    }
  }
  async function importFile(file) {
    if (!file) return;
    try {
      if (file.size>20000) throw Error('技能文件最大 20 KiB。');
      const parsed=parseSkillFile(await file.text(),file.name);
      edit(parsed);
    } catch(error) {setInfo(error.message);}
  }
  const writable=session && prefs && !busy;
  const feedback=info && <p className="skill-feedback" role="status">{info}</p>;
  let body;
  if (page==='settings-skill-community') {
    body=<>
      <div className="skill-import-action">
        <Button disabled={Boolean(session && (!writable || skills.length>=16))} onClick={()=>session ? picker.current.click() : login()}>导入 SKILL.md</Button>
        <input type="file" hidden ref={picker} aria-label="导入 SKILL.md" accept=".md,.markdown" onChange={e=>{importFile(e.target.files[0]);e.target.value='';}}/>
      </div>
      <section className="skill-deck" aria-label="推荐技能">{community.map(row=>{
        const existing=skills.find(it=>it.name===row.name);
        return <article className="skill-card" key={row.name}><SkillMark name={row.name}/><div>
          <strong>{skillTitle(row)}</strong><p title={row.summary}>{row.summary}</p><small>官方推荐</small>
          <div className="skill-actions"><a href={row.download} download="SKILL.md" aria-label={'下载'+skillTitle(row)}>下载</a>
            {existing ? <span>{existing.prompt===row.prompt?'已添加':'已有同名技能'}</span> : session &&
              <Button kind="small" disabled={!writable || skills.length>=16} aria-label={'添加'+skillTitle(row)}
                onClick={()=>save({skills:[...skills,{name:row.name,originalName:row.originalName,description:row.description,prompt:row.prompt}]},'技能已添加。')}>添加</Button>}
          </div></div></article>;
      })}</section>{skills.length>=16 && <p className="hint">已达到 16 个个人技能上限。</p>}</>;
  } else if (page==='settings-skill-detail') {
    body=!item ? <p role="status">{session && !prefs ? '正在载入…' : '此技能已移除或不可用。'}</p> :
      <><div className="skill-detail-title"><SkillMark name={item.name}/><h2>{skillTitle(item)}</h2></div>
        <section className="skill-description"><h2>描述</h2><p>{item.description || item.prompt}</p></section>
        <dl className="skill-properties"><div><dt>状态</dt><dd><label><span>{enabled?'已启用':'已停用'}</span>
          <input type="checkbox" role="switch" aria-label={'启用'+skillTitle(item)} checked={enabled} disabled={!writable} onChange={e=>toggleSkill(e.target.checked)}/></label></dd></div>
          <div><dt>来源</dt><dd>{sourceOf(item)}</dd></div></dl>
        <div className="skill-actions">
          <Button disabled={!item.enabled || busy} onClick={()=>session ? askShadow({text:item.builtin && !item.method ? item.prompt : '/'+item.name+' '}) : login()}>使用</Button>
          {!item.builtin && <><Button disabled={!writable} onClick={()=>edit(item)}>编辑</Button>
            <Button disabled={!writable} onClick={()=>{setInfo('');setDeleting(true);}}>删除</Button></>}
        </div></>;
  } else {
    body=<>
      <PageTool headerOnly><div className="skill-add-wrap" ref={menuHost}><button type="button" className="icon-button top-settings" title="添加技能" aria-label="添加技能" ref={menuButton}
        aria-expanded={menu} onClick={()=>setMenu(!menu)}><Icon name="plus" size={26}/></button>
        {menu && <div className="skill-add-panel"><button onClick={()=>edit(null)} disabled={session && (!prefs || skills.length>=16)}><Icon name="write"/>创建技能</button>
          <button onClick={()=>{setMenu(false);go('settings-skill-community');}}><Icon name="download"/>安装社区技能</button></div>}
      </div></PageTool>
      <section className="skill-deck" aria-label="我的技能">{items.map(row=>{
        const source = recommendation(row);
        const brief = row.brief || (source && (!row.description || row.description===source.description) && source.summary) || row.description || row.prompt;
        return <button key={row.id} className="skill-card" onClick={()=>go('settings-skill-detail',{skillId:row.id})}><SkillMark name={row.name}/>
          <span><strong>{skillTitle(row)}</strong><span className="skill-brief" title={row.description || row.prompt}>{brief}</span>
            <small>{sourceOf(row)}{!row.enabled && ' · 已停用'}</small></span><Icon name="chevron" size={15}/></button>;
      })}</section></>;
  }
  return <div className="page-body skill-library">{body}{!draft && !deleting && feedback}
    {draft && <Modal title={draft.original?'编辑技能':'创建技能'} busy={busy} onClose={()=>{setDraft(null);setInfo('');}}>
      <form className="skill-form" onSubmit={submit}>{[['name','技能名称',48],['description','用途描述',skillDescriptionLimit],['prompt','技能指令',2400]].map(([key,label,limit])=>{
        const Field=key==='prompt'?'textarea':'input';
        return <label key={key}>{label}<Field required={key!=='description'} maxLength={limit} value={draft[key]} onChange={e=>setDraft({...draft,[key]:e.target.value})}/></label>;
      })}{feedback}<Button type="submit" kind="primary wide" disabled={busy}>保存技能</Button></form>
    </Modal>}
    {deleting && item && <Modal title={'删除「'+skillTitle(item)+'」？'} busy={busy} onClose={()=>{setDeleting(false);setInfo('');}}>
      {feedback}<Button kind="primary wide" disabled={busy} onClick={async()=>{
        if(await save({skills:skills.filter(row=>row.name!==item.name)},'技能已删除。')) {setDeleting(false);go('settings-skills',{replace:true});}
      }}>确认删除</Button></Modal>}
  </div>;
}
