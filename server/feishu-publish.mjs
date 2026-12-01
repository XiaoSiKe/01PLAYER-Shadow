import { createHash, randomUUID } from 'node:crypto';
import { problem } from './domain-common.mjs';
import { knowledgeDocument } from './personal-modules.mjs';

const wiki = '/open-apis/wiki/v2/spaces';
const docs = '/open-apis/docx/v1/documents/';
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
const noteDigest = note => createHash('sha256').update(JSON.stringify([note.title, note.text])).digest('hex');
const audience = '飞书个人文档库。能打开目标页面的飞书协作者也可能看到写入的内容。';
const publicationWhere = 'owner_id=? AND space_id=? AND node_token=? AND note_id=? AND note_hash=?';

async function documentRevision(read, documentId) {
  const {document} = await read(docs + documentId, {});
  if (document?.document_id !== documentId || !Number.isSafeInteger(document.revision_id) || document.revision_id < 1)
    problem(502, '飞书未返回可核对的文档版本。');
  return document.revision_id;
}

async function personalSpace(read) {
  const { space } = await read(wiki + '/my_library', {});
  if (!validId(space?.space_id) || space.space_type !== 'my_library' || space.visibility !== 'private' || space.open_sharing !== 'closed')
    problem(409, '请在飞书核对个人文档库的私有可见性与互联网分享设置后重试。');
  return space;
}

function nodeMatches(node, spaceId, parent, title) {
  return node?.space_id === spaceId && node.node_type === 'origin' && node.obj_type === 'docx' &&
    validId(node.node_token) && validId(node.obj_token) && (node.parent_node_token || '') === parent && node.title === title;
}

async function destination(read, selection) {
  const space = await personalSpace(read);
  if (space.space_id !== selection.spaceId) problem(409, '飞书账号或目标空间已变更，请重新选择。');
  if (!selection.parent) return { path: String(space.name || '我的文档库') };
  const { node } = await read(wiki + '/get_node', {token: selection.parent});
  if (node?.node_type !== 'origin' || node.space_id !== space.space_id || node.node_token !== selection.parent ||
      node.title !== selection.label || (node.parent_node_token || '') !== selection.parentOfTarget)
    problem(409, '目标页面已移动或改名，请重新选择。');
  return { path: String(space.name || '我的文档库') + ' / ' + node.title, node };
}

async function findNotebook(read, spaceId, parent) {
  const matches = [];
  let cursor;
  const seen = new Set();
  do {
    const page = await read(wiki + '/' + spaceId + '/nodes', {page_size:50,
      ...(parent && {parent_node_token:parent}), ...(cursor && {page_token:cursor})});
    if (!Array.isArray(page.items)) problem(502, '飞书未返回完整的目标目录。');
    matches.push(...page.items.filter(node => nodeMatches(node, spaceId, parent, 'Shadow')));
    if (matches.length > 1) problem(409, '这里有多个 Shadow 页面，请在目录中直接选择其中一个。');
    if (!page.has_more) break;
    cursor = page.page_token;
    if (typeof cursor !== 'string' || !cursor || cursor.length > 2048 || seen.has(cursor))
      problem(502, '飞书目录页码无效，请重试。');
    seen.add(cursor);
  } while (cursor);
  return matches[0];
}

function wikiUrl(node) {
  try {
    const url = new URL(node.url);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      /(^|\.)feishu\.cn$/.test(url.hostname) && url.pathname === '/wiki/' + node.node_token)
      return url.origin + url.pathname;
  } catch {}
  return 'https://feishu.cn/wiki/' + node.node_token;
}

function contentBlocks(note) {
  const heading = { block_type: 4, heading2: { elements: [{ text_run: { content: note.title } }] } };
  const chars = Array.from(note.text);
  const blocks = [heading];
  for (let i=0; i < chars.length; i+=1600)
    blocks.push({block_type:2, text:{elements:[{text_run:{content:chars.slice(i,i+1600).join('')}}]}});
  return blocks;
}

async function findWrittenSection(read, doc, expected, revision) {
  function plain(block) {
    return (block?.heading2 || block?.text)?.elements?.map(element => element.text_run?.content || '').join('');
  }
  const sequence = expected.map(block => ({type:block.block_type, text:plain(block)}));
  const cursors = new Set();
  let cursor, position = 0, heading, match;
  do {
    const page = await read(docs + doc + '/blocks/' + doc + '/children', {document_revision_id:revision,
      page_size:50, ...(cursor && {page_token:cursor})});
    if (!Array.isArray(page.items) || typeof page.has_more !== 'boolean')
      problem(502, '飞书未返回完整分页，无法核对已经写入的内容。');
    for (const block of page.items) {
      if (block.block_type === 4) { position = 0; heading = block.block_id; }
      const part = sequence[position];
      if (part?.type !== block.block_type || part.text !== plain(block)) { position = 0; continue; }
      if (++position === sequence.length) {
        if (!validId(heading) || match) problem(409, '飞书页面里有多份相同正文，无法唯一核对。请在目标页面核对后再操作。');
        match = heading;
        position = 0;
      }
    }
    if (!page.has_more) break;
    cursor = page.page_token;
    if (typeof cursor !== 'string' || !cursor || cursor.length > 2048 || cursors.has(cursor))
      problem(409, '请在飞书页面核对上次写入的内容。');
    cursors.add(cursor);
  } while (cursor);
  return match || null;
}

export function createFeishuPublisher(db) {
  const active = new Set();
  return async function publish(action, owner, body, client) {
    const {read, write, issue, open} = client;
    if (action === 'write-library') {
      const space = await personalSpace(read);
      const title = String(space.name || '我的文档库');
      return {title, folder:issue('folder', {spaceId:space.space_id, spaceName:title, personal:true}),
        target:issue('write-target', {spaceId:space.space_id, parent:'', label:title})};
    }
    const preview = action === 'publish-preview';
    const selected = open(preview ? body.target : body.confirmation, preview ? 'write-target' : 'publication');
    const note = knowledgeDocument(db, owner, preview ? body.noteId : selected.noteId);
    const digest = noteDigest(note);
    if (!preview && digest !== selected.digest) problem(409, '资料内容已变更，请重新预览。');
    const {spaceId, parent} = selected;
    const dest = await destination(read, selected);
    const directlySelected = dest.node?.title === 'Shadow' && dest.node.obj_type === 'docx';
    const targetKey = [owner, spaceId, parent];
    const lock = JSON.stringify(targetKey);
    if (!preview && active.has(lock)) problem(409, '此目录正在写入，请稍后核对回执。');
    if (!preview) active.add(lock);
    try {
      let node = directlySelected ? dest.node : null;
      const recorded = db.prepare('SELECT node_token,rejected_attempt FROM feishu_notebooks WHERE owner_id=? AND space_id=? AND parent_token=?').get(...targetKey);
      if (!node && recorded?.node_token) {
        const lookup = await read(wiki + '/get_node', {token:recorded.node_token});
        if (!nodeMatches(lookup.node, spaceId, parent, 'Shadow') || lookup.node.node_token !== recorded.node_token)
          problem(409, '已关联的 Shadow 页面已移动或更改，请在目录中重新选定目标。');
        node = lookup.node;
      }
      if (!node) node = await findNotebook(read, spaceId, parent);
      if (!node && recorded && !recorded.rejected_attempt)
        problem(409, '上次创建 Shadow 页面尚未获得回执。请在飞书核对，若页面不存在可手动创建，再重新预览。');
      if (preview) {
        const proof = {spaceId,parent,parentOfTarget:selected.parentOfTarget,label:selected.label,
          noteId:note.id,digest,nodeToken:node?.node_token || '', rejectedAttempt:recorded?.rejected_attempt};
        let retryNotice = recorded?.rejected_attempt ? '飞书已拒绝上次建页请求。确认后将再次创建。' : '';
        const record = node && db.prepare('SELECT * FROM feishu_publications WHERE ' + publicationWhere)
          .get(owner,spaceId,node.node_token,note.id,digest);
        if (record && !record.block_id) {
          const revision = await documentRevision(read, node.obj_token);
          if (revision > record.revision && !await findWrittenSection(read,node.obj_token,contentBlocks(note),revision)) {
            proof.retry = {revision, previousToken:record.client_token};
            retryNotice = '目标文档已更新，已在当前版本核对全部章节，未找到上次写入的内容。确认后将重新写入。';
          }
        }
        return {title:note.title, text:note.text, path:dest.path + (directlySelected ? '' : ' / Shadow'), audience,
          retryNotice, createsNotebook:!node, link:node ? wikiUrl(node) : null, confirmation:issue('publication',proof)};
      }
      const ownCreation = !selected.nodeToken && recorded?.node_token === node?.node_token;
      if (node && selected.nodeToken !== node.node_token && !ownCreation)
        problem(409, '目标目录中的 Shadow 页面已变化，请重新预览并核对链接。');
      if (!node && selected.nodeToken) problem(409, '预览时的 Shadow 页面已移动，请重新预览。');
      if (!node) {
        if (recorded) {
          if (selected.rejectedAttempt !== recorded.rejected_attempt)
            problem(409,'飞书已拒绝上次建页请求，请重新预览。');
          db.prepare('UPDATE feishu_notebooks SET rejected_attempt=NULL WHERE owner_id=? AND space_id=? AND parent_token=?').run(...targetKey);
        } else db.prepare('INSERT INTO feishu_notebooks(owner_id,space_id,parent_token) VALUES(?,?,?)').run(...targetKey);
        let created;
        try {
          created = await write(wiki + '/' + spaceId + '/nodes', {}, {
            obj_type:'docx', node_type:'origin', title:'Shadow', ...(parent && {parent_node_token:parent})});
        } catch (error) {
          if (error.definitelyRejected) db.prepare('UPDATE feishu_notebooks SET rejected_attempt=? WHERE owner_id=? AND space_id=? AND parent_token=?')
            .run(randomUUID(), ...targetKey);
          throw error;
        }
        if (!nodeMatches(created.node, spaceId, parent, 'Shadow')) problem(502, '飞书创建回执不完整，请重新预览。');
        node = created.node;
      }
      if (!directlySelected) db.prepare(`INSERT INTO feishu_notebooks(owner_id,space_id,parent_token,node_token) VALUES(?,?,?,?)
        ON CONFLICT(owner_id,space_id,parent_token) DO UPDATE SET node_token=excluded.node_token,rejected_attempt=NULL`).run(...targetKey,node.node_token);
      if (!validId(node.obj_token)) problem(502, '飞书没有返回有效的文档编号。');
      const identity = [owner, spaceId, node.node_token, note.id, digest];
      const fetchRecord = db.prepare('SELECT * FROM feishu_publications WHERE ' + publicationWhere);
      let record = fetchRecord.get(...identity);
      const receipt = block => ({published:true,title:note.title,link:wikiUrl(node) + '#' + block});
      function saveReceipt(block) {
        db.prepare('UPDATE feishu_publications SET block_id=?,published_at=? WHERE '+publicationWhere).run(block,new Date().toISOString(),...identity);
        return receipt(block);
      }
      if (record?.block_id) return receipt(record.block_id);
      const revision = await documentRevision(read, node.obj_token);
      if (!record) {
        db.prepare(`INSERT OR IGNORE INTO feishu_publications(owner_id,space_id,node_token,note_id,note_hash,client_token,revision)
          VALUES(?,?,?,?,?,?,?)`).run(...identity,randomUUID(),revision);
        record = fetchRecord.get(...identity);
        if (record.block_id) return receipt(record.block_id);
      }
      const blocks = contentBlocks(note);
      if (record.revision !== revision) {
        if (revision < record.revision) problem(409,'目标文档版本发生变化，请重新核对。');
        const block = await findWrittenSection(read,node.obj_token,blocks,revision);
        if (block) return saveReceipt(block);
        if (selected.retry?.revision !== revision || selected.retry.previousToken !== record.client_token)
          problem(409,'目标文档已更新，未找到上一份内容。请重新预览并确认是否写入新版本。');
        db.prepare('UPDATE feishu_publications SET client_token=?,revision=? WHERE '+publicationWhere+' AND client_token=? AND block_id IS NULL')
          .run(randomUUID(),revision,...identity,record.client_token);
        record = fetchRecord.get(...identity);
        if (record.block_id) return receipt(record.block_id);
      }
      await destination(read, selected);
      const checked = await read(wiki + '/get_node', {token:node.node_token});
      if (!nodeMatches(checked.node, spaceId, directlySelected ? selected.parentOfTarget : parent, 'Shadow') ||
          checked.node.node_token !== node.node_token || checked.node.obj_token !== node.obj_token)
        problem(409, '写入前目标页面发生变化，请重新预览。');
      if (noteDigest(knowledgeDocument(db, owner, note.id)) !== digest) problem(409, '资料内容已变更，请重新预览。');
      const saved = await write(docs + node.obj_token + '/blocks/' + node.obj_token + '/children',
        {document_revision_id:record.revision,client_token:record.client_token}, {index:-1,children:blocks});
      const first = saved.children?.[0]?.block_id;
      if (saved.children?.length !== blocks.length || !validId(first)) problem(502, '飞书写入回执不完整，请使用同一份预览重试。');
      return saveReceipt(first);
    } finally {
      if (!preview) active.delete(lock);
    }
  };
}
