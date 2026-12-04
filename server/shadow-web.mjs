import { networkAction } from './shadow-network.mjs';
import { shadowJsonTool } from './shadow-tool-definition.mjs';

const personalContext = /我的|我们(?:的|班|学校|公司|家)|本人|我住|我家|我叫|我和|身份证|居民证|学号|手机号|电子邮件|邮箱|家庭住址|病历|转账|银行卡|私有|私人|机密|内网|飞书参考资料|WHOOP 参考资料|\bmy\s+(?:name|address|phone|email|account|password|schedule|medical)\b|private\s+(?:data|notes|messages|account|key)/iu;
const sensitiveValue = /验证码|口令|密码|密钥|访问令牌|api[ _-]?key|access[ _-]?token|bearer\s|password|secret|(?:sk|ghp|gho)[_-][\w-]{6,}|https?:|www\.|localhost|@|\b\d{7,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b/iu;
const containsPrivateText = value => {
  const text = value.normalize('NFKC');
  return personalContext.test(text) || sensitiveValue.test(text);
};

function publicQuery(text, query) {
  return query.length >= 2 && query.length <= 120 && text.includes(query) && !containsPrivateText(query) &&
    /^[\p{L}\p{M}\p{N} .+&%#，,、:：()（）’'·\-]+$/u.test(query);
}

// A model may select a public phrase in the current user message. History,
// prompt settings, private tool output and generated prose never become a query.
export function publicWebTool({ text, check, signal, addSources }) {
  const prompt = text.replace(/^(?:我的问题是|我想问(?:一下)?)[\s：:，,]*/u, '');
  if (containsPrivateText(prompt)) return null;
  let queried = false;
  return shadowJsonTool('web_search', '在确实需要实时或来源可验证的公开资料时检索网页。query 是这条玩家消息中逐字出现的简短公开主题，不能拼入其它内容。只在需要时使用。', {
    type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false,
  }, async ({ query: value }) => {
    check();
    const query = value.trim();
    if (queried || !publicQuery(prompt, query)) return { sources: [], unavailable: true };
    queried = true;
    try {
      const { sources } = await networkAction('web', query, signal);
      check();
      addSources(sources);
      return { sources };
    } catch {
      check();
      return { sources: [], unavailable: true };
    }
  });
}
