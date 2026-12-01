import {useRef,useState} from 'react';
import {Button,Modal} from './kit';
import {messageLimit} from './voice-draft';
import {feishuExcerptLabel} from '../shared/feishu-excerpt';
import {externalCommand} from '../shared/shadow-preferences';

export default function FeishuExcerpt({doc,draftText,close,append}) {
  const source=useRef(null);
  const prefix=feishuExcerptLabel+doc.spaceName+' / '+doc.title+'\n引用原文：\n';
  const capacity=Math.max(0,messageLimit-draftText.length-(draftText ? 2 : 0)-prefix.length);
  const searchDraft=Boolean(externalCommand(draftText+'\n'+prefix));
  const [quote,setQuote]=useState(doc.text.length<=capacity ? doc.text : '');
  const [issue,setIssue]=useState('');
  const text=quote.trim();
  const canAdd=!searchDraft && text.length>0 && text.length<=capacity && doc.text.includes(text);
  return <Modal title="带入 Shadow 草稿" onClose={close}>
    <div className="rhythm-form">
      <p>{doc.spaceName} / {doc.title}</p>
      {doc.text.length>capacity && <><label>原文（可选中一段）<textarea readOnly ref={source} value={doc.text}/></label>
        <Button onClick={()=>{
          const field=source.current, selected=field.value.slice(field.selectionStart,field.selectionEnd);
          if(!selected.trim()) return setIssue('请先在原文中选中一段文字。');
          setQuote(selected);setIssue('');
        }}>取选中的段落</Button></>}
      <label>准备引用的片段<textarea value={quote} onChange={e=>setQuote(e.target.value)}/></label>
      <small>可加入 {capacity} 字。摘录会附在当前草稿末尾；点发送后，它将随这次对话保存，在模型模式下也会发给所选模型。</small>
      {issue && <p role="status">{issue}</p>}
      {searchDraft && <p role="status">当前草稿是外部搜索指令。请先在 Shadow 中改为普通提问，再带入私人摘录。</p>}
      {text && !canAdd && !searchDraft && <p role="status">{text.length>capacity ? '选段超过剩余字数，请缩短。':'请引用连续的原文片段。'}</p>}
      <div className="actions"><Button onClick={close}>取消</Button>
        <Button kind="primary" disabled={!canAdd} onClick={()=>{close();append({appendText:prefix+text});}}>将摘录加入草稿</Button></div>
    </div>
  </Modal>;
}
