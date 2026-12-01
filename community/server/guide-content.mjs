// CMS groups are the website's complete guide content. Ordering comes from the editor.
const identifier = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const reserved = ['reading', 'guide-content'];
const guideVersion = 2;
const introMetadata = { author: '', university: '', uploadedAt: '' };
const startGroup = {
  id: 'reading-start',
  title: '开始阅读',
  chapters: [
    { ...introMetadata, id: 'overview', title: '攻略首页',
      body: '一本面向大学生的学习、生活与 AI 实践指南。' },
    { ...introMetadata, id: 'skill', title: '安装 Skill',
      body: [
        '在支持 Agent Skills 的 AI 助手里，带着一个课程问题、学习卡点或小项目开始。',
        '## 安装命令',
        '```sh\nnpx skills add XiaoSiKe/01player-earth-survival-guide --skill 01player-earth-survival-guide\n```',
        '## 下载与源码',
        '版本 `v0.3.2`',
        '- [下载 Skill 安装包](https://raw.githubusercontent.com/XiaoSiKe/01player-earth-survival-guide/main/01player-earth-survival-guide.zip)\n- [查看 Skill 源码](https://github.com/XiaoSiKe/01player-earth-survival-guide/tree/main/01player-earth-survival-guide)',
      ].join('\n\n') },
  ],
};
const encoder = new TextEncoder();
const starterBytes = new Map(startGroup.chapters.map(({ id, body }) => [id, encoder.encode(body).length]));

const storedGroups = content => Array.isArray(content) ? content : content?.version === guideVersion ? content.groups : null;
export const storeGuideGroups = groups => ({ version: guideVersion, groups });

export function validateGuide(content) {
  try {
    const rows = storedGroups(content);
    if (!Array.isArray(rows) || rows.filter(group => group?.id !== startGroup.id).length > 100)
      throw Error('攻略最多可添加 100 个目录。');
    const ids = new Set(reserved);
    let count = 0, bytes = 0;
    function id(value, group = false) {
      if (typeof value !== 'string' || value.length > 64 || !identifier.test(value) || ids.has(value) || (group && !value.startsWith('reading-')))
        throw Error('攻略目录或文章的固定标识无效或重复。');
      ids.add(value);
    }
    function text(value, max, name, required = false) {
      if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw Error(name + '未填写或超出长度限制。');
    }
    for (const group of rows) {
      if (!group || typeof group !== 'object') throw Error('目录格式无效。');
      id(group.id, true); text(group.title, 120, '目录标题', true);
      if (group.collection !== undefined) text(group.collection, 120, '所属合集');
      if (!Array.isArray(group.chapters)) throw Error('文章列表格式无效。');
      for (const article of group.chapters) {
        if (!article || typeof article !== 'object') throw Error('文章格式无效。');
        id(article.id); text(article.title, 120, '文章标题', true);
        text(article.body, 128 * 1024, 'Markdown 正文');
        for (const key of ['author', 'university']) text(article[key], 120, key === 'author' ? '作者' : '作者大学');
        text(article.uploadedAt, 10, '上传日期');
        if (article.uploadedAt && (!/^\d{4}-\d{2}-\d{2}$/.test(article.uploadedAt) || !Number.isFinite(Date.parse(article.uploadedAt)) || new Date(article.uploadedAt).toISOString().slice(0, 10) !== article.uploadedAt))
          throw Error('请选择有效的上传日期。');
        const length = encoder.encode(article.body).length;
        // Bundled articles must also fit when an older guide already uses its quota.
        bytes += Math.max(0, length - (starterBytes.get(article.id) ?? 0));
        if (!starterBytes.has(article.id)) count++;
        if (length > 128 * 1024 || bytes > 6 * 1024 * 1024 || count > 100) throw Error('攻略最多 100 篇文章，每篇正文最多 128 KB，总正文最多 6 MB。');
      }
    }
    return true;
  } catch (error) { return error.message; }
}
export function readGuideGroups(content) {
  const valid = validateGuide(content);
  if (valid !== true) throw Error(valid);
  const rows = storedGroups(content);
  // Old publications and drafts used a plain array. Once saved in the editor,
  // the groups are authoritative, including a deliberate deletion.
  if (Array.isArray(content) && rows.length &&
      !rows.some(group => group.id === startGroup.id ||
        group.chapters.some(chapter => chapter.id === 'overview' || chapter.id === 'skill'))) {
    return [structuredClone(startGroup), ...rows];
  }
  return rows;
}

export function guideContent(content) {
  const rows = readGuideGroups(content);
  return {
    groups: rows.map(({ id, title, collection, chapters }) => ({ id, title,
      ...(collection?.trim() ? { collection: collection.trim() } : {}),
      chapters: chapters.map(({ id, title }) => ({ id, title })) })),
    articles: Object.fromEntries(rows.flatMap(group => group.chapters.map(({ id, title, body, author, university, uploadedAt }) =>
      [id, { title, body, author, university, uploadedAt }]))),
  };
}
