// These edits apply to an extracted action, never to the saved utterance or a title typed in the editor.
const actionVerbs = '整理|修改|检查|核对|校对|确认|提交|归档|准备|复习|讨论|沟通|商量|研究|复盘|联系|预订|购买|查看';
const softenedVerb = new RegExp('(' + actionVerbs + ')一下(?!子)', 'gu');
const objectFirst = new RegExp('^把(.+?)(?:给)?(' + actionVerbs + ')$', 'u');
const meeting = /^(?<people>(?:与|和|陪).+?)?(?:开(?:一?[个场次])?会(?:议)?|有(?:一?[个场次])?会(?:议)?|会议?)(?:[，,\s]*(?:主要(?:是)?(?:想|要)?)?(?<topic>(?:讨论|沟通|确认|商量|研究|核对|评审|复盘|对齐).+))?$/u;

export function concisePlanTitle(activity) {
  const original = activity.trim();
  if (/[“”「」『』《》"]/u.test(original)) return original;
  const action = original
    .replace(/^(?:(?:嗯+|呃+|额+|唔+)[，,\s]*)+/u, '')
    .replace(/^(?:请)?(?:帮我|替我|给我)(?=订|买|整理|确认|检查|联系)/u, '')
    .replace(/^(?:我们?|咱们)(?:需要|打算|准备要|要|得)/u, '')
    .replace(/^跟(?=.+(?:开|讨论|沟通|见面|看展|确认|核对))/u, '与')
    .replace(/(?:聊一聊|聊聊|谈一谈|谈谈)(?=.+)/gu, '讨论')
    .replace(softenedVerb, '$1')
    .replace(/(打|回)个电话/gu, '$1电话')
    .replace(/订个票/gu, '订票')
    .replace(/[啊呀啦]+[。！!]?$/u, '')
    .replace(/[。！!]$/u,'').trim();
  const event = meeting.exec(action)?.groups;
  if (event?.topic) return (event.people || '') + event.topic;
  if (event) return event.people ? event.people + '开会' : '会议';
  const namedMeeting = /^(?:开|有)一?[个场次](.+会(?:议)?)$/u.exec(action);
  if (namedMeeting) return namedMeeting[1];
  const phone = /^给([^，,。]{1,40}?)打(?:一个)?电话(.*)$/u.exec(action);
  if (phone) return '致电' + phone[1] + phone[2];
  const object = objectFirst.exec(action);
  return object ? object[2] + object[1] : action || original;
}
