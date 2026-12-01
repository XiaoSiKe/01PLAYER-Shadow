import { createHash } from 'node:crypto';
import { problem } from './domain-common.mjs';

// This check runs locally at every public writing surface, before any text becomes visible.
const variantPairs = '廣广 賭赌 賣卖 買买 價价 優优 銷销 聯联 絡络 電电 號号 賺赚 錢钱 領领 獎奖 負负 責责 藥药 賽赛 預预 測测 選选 總总 統统 獨独 臺台 灣湾 國国 黨党 爭争 議议 時时 論论 談谈 動动 員员 轉转 發发 組组 織织 參参 與与 權权 運运 網网 貸贷 禮礼 傳传 黃黄 線线 賬账 碼码 現现 應应 徵征 務务 體体 驗验 團团 購购 約约 機机 點点 擊击 聞闻 頻频 輸输 給给 訂订 頭头 頁页 資资 寫写 進进 開开 獲获 實实 會会 費费 療疗 學学 戶户 護护 簡简 訊讯 場场 獻献 潔洁 準准 搖摇 獸兽 來来 達达 歐欧 舉举 聲声 館馆';
const variants = new Map(variantPairs.split(' ').map(pair => [pair[0], pair[1]]));
const traditional = new RegExp('[' + [...variants.keys()].join('') + ']', 'gu');
const ignorables = /[\p{Default_Ignorable_Code_Point}\p{M}]/gu;
const wordCharacters = /[^\p{L}\p{N}]/gu;
const fingerprintSeparators = /[^\p{L}\p{N}\p{Extended_Pictographic}]/gu;
// Remove specific prevention phrases before matching. Other claims or offers in
// the same sentence still go through every rule.
const preventionPhrases = /(?:远离|抵制|预防|防范|警惕|打击)(?:网络赌博|赌博平台|色情网站|毒品交易|刷单(?:返利)?骗局)|刷单(?:返利)?骗局|刷单(?:返利)?诈骗/gu;
const riskRules = [
  {
    message: '这里分享日常生活，请移除广告、交易引流或站外招揽后再发。',
    patterns: [
      /刷单|返佣|日结高薪|兼职日结|带你发财|稳赚不赔|保本高收益|免费领(?:红包|现金|福利)|(?:领|送|赚)红包.{0,8}(?:进群|扫码|点击)|(?:招|诚招|招募)(?:代理|下线|兼职刷单)|低价代(?:购|写|考|办)/u,
      /(?:论文|作业|考试)代(?:写|做|考)|(?:引流|拉新)(?:推广|返现|渠道)|(?:扫码|加微|加我|加v|加vx|加群|私聊|私信|联系).{0,12}(?:领券|购买|下单|优惠|代理|返利|返现|赚钱|入会|报价|接单|拿货)/u,
      /(?:特价|促销|优惠券|代购|推广|货源|兼职|代理|下单|返利|代写|加群|购买链接|接单).{0,14}(?:私聊|私信|联系|扫码|下单|进群|加群|加微|加我|加v|购买链接|包邮)|广告招商|广告推广|推广广告|广告投放|满减促销/u,
      /招商加盟|限时(?:优惠|特价)|免费领取优惠券|付费推广|优惠促销|点击.{0,6}(?:推广链接|领取福利|免费领取)/u,
      /(?:加(?:我)?(?:微信|威信|薇信|微讯|wechat|vx|qq)|(?:微信号|威信号|微商|vx号|联系微信)|扫码(?:加群|加微)).{0,15}[a-z0-9]{3,}/u,
      /(?:加v|加微|加vx|v信|vx)(?:信|号)?[a-z0-9]{4,}|(?:联系|咨询|加我|加微)(?:电话|手机|号码|微信)?1[3-9]\d{9}|buyfollowers|affiliate(?:link|deal)/u,
      /(?:高薪|高额回报|躺赚|提现|贷款秒批).{0,10}(?:兼职|免押金|加群|私信|私聊|联系|名额|零门槛)|加(?:我)?微(?:信)?(?:群|领福利|领券)|购买.{0,3}(?:点链接|私我)|引流加粉/u,
      /(?:日赚|日入|月入)(?:\d|[一二三四五六七八九十百千万]){2,}.{0,10}(?:私聊|加群|扫码|联系|零门槛)|扫码(?:入群|进群).{0,6}(?:领|赚|提现)|(?:优惠券|返现|返利|特惠|代购).{0,8}(?:找我|加我|加群|扫码)/u,
      /(?:加|关注)(?:公众号|店铺|客服).{0,10}(?:领券|福利|下单|购买)|联系(?:客服|店主).{0,8}(?:下单|领券|返利)|点击(?:链接|下方).{0,6}(?:领券|免费领|下单)|(?:特价|热卖|优惠|返利).{0,5}(?:抢购|包邮|链接)/u,
      /promocode|cashbonus|workfromhomeearn|dm(?:me)?to(?:buy|order)/u,
    ],
    raw: /(?:微信|v信|vx|qq|wechat|telegram)\s*[:：=]\s*[@a-z0-9_-]{3,}|(?:https?:\/\/)?(?:t\.me|bit\.ly|tinyurl\.com|t\.cn|wa\.me)\/[^\s]+|[?&](?:aff(?:iliate)?_?id|referral_?code)=/i,
  },
  {
    message: '请移除色情内容或性交易招揽后再发。',
    patterns: [
      /小黄片|成人视频|成人(?:网站|直播|服务)|色情(?:资源|网站|视频|直播|服务|交易|内容分享)|裸聊|裸照(?:互换|出售|福利)|约炮|招嫖|援交|上门(?:特殊服务|约爱|包夜)|一夜情(?:约|交友)|av(?:资源|网站)/u,
      /色情(?:片源|图片|小说|链接|群)|裸照(?:私发|售卖)|(?:私发|发你|售卖)裸照|成人交友.{0,5}(?:私聊|约见|扫码|联系)|(?:成人|情色)(?:大片|资源)|黄色(?:网站|视频)|无码(?:色情|成人)|卖淫/u,
      /sexcam|pornhub|onlyfans.{0,8}(?:订阅|福利|subscribe)|buynudes|nsfw(?:content|photos)|色情片/u,
    ],
    raw: /\b(?:porn(?:ography)?|escort services?|nudes for sale)\b/i,
  },
  {
    message: '请移除赌博、博彩或招揽下注的内容后再发。',
    patterns: [
      /博彩(?:平台|网站|群|投注|返利|开户|代理)|赌场(?:平台|开户|在线|网址|入口|下注|代理)|网络赌博|在线赌博|线上赌博|线上赌场|百家乐|六合彩(?:特码|预测|开奖|内幕|下注|必中)/u,
      /(?:彩票|体彩|福彩)(?:稳赚|必中|内幕|预测群)|(?:网上|体育|赛事|足球|篮球)(?:博彩|下注|赌球)|(?:欢迎|接受|在线|进群|跟单|开户)(?:下注|投注|赌球)|(?:赌博|赌球)(?:网站|平台|群|代理|下注|开户)/u,
      /(?:赌博|博彩)(?:广告|引流|开户|充值|返现)|(?:一起|来|欢迎)(?:赌钱|赌球|下注)|(?:赌球|赌钱)(?:入群|加群)|(?:买球|带你下注).{0,6}(?:稳赚|提现|返现)/u,
      /(?:充值|跟单|下注).{0,6}(?:返利|翻倍|稳赚)|onlinecasino|sportsbetting|bettingsite/u,
    ],
  },
  {
    message: '请移除毒品买卖、招揽或鼓励吸食的内容后再发。',
    patterns: [
      /(?:出售|供应|兜售|购买|卖|买|售|求购|代购|批发|提供|来点|试试)(?:点|些)?(?:毒品|大麻|冰毒|海洛因|摇头丸|可卡因|k粉)/u,
      /(?:大麻|冰毒|海洛因|摇头丸|可卡因|k粉|毒品).{0,6}(?:现货|到货|有货|邮寄|包邮|送货|出售|货源|批发|交易群|购买渠道|送上门)|(?:一起|教你|来试试|体验)(?:吸毒|吸食毒品|嗑药|飞叶子)/u,
      /毒品(?:买卖|交易|团购|出售)|(?:供应|出售|求购).{0,5}(?:冰毒|海洛因|摇头丸|可卡因)|(?:drugdealers?|illegaldrugs).{0,6}(?:contact|forsale)/u,
      /(?:buy|selling|forsale)(?:cocaine|methamphetamine|heroin|cannabis|weed)|(?:cocaine|heroin|weed)forsale/u,
    ],
  },
  {
    message: '这里分享日常生活，请移除时政议论、政治宣传或政治动员后再发。',
    patterns: [
      /(?:时事政治|时政)(?:评论|热评|讨论|分析|观点|辩论|直播|解读)|(?:聊聊|讨论|分析|点评|谈谈)(?:一下)?(?:时政|国际政治|国家政治|政治(?:话题|局势|体制|立场)?)/u,
      /(?:政治|政党)(?:宣传|动员|纲领|集会|辩论|运动|游行|主张|立场|口号|拉票)/u,
      /(?:拉票|助选|加入|支持|反对|抵制|推翻|打倒|抨击|颠覆)(?:本届|该国|某国)?(?:中国共产党|共产党|国民党|民主党|共和党|执政党|反对党|政党|政府|政权)|(?:总统|国会|议会|国民议会)(?:选举|大选|候选人|竞选)/u,
      /(?:支持|反对|推动|宣扬|鼓吹)(?:台独|港独|藏独|国家分裂|分裂国家)|(?:煽动|鼓动)(?:颠覆政权|分裂国家)|反政府(?:宣言|游行|集会|组织)|(?:政治|时政|国际政治)话题/u,
      /(?:各国|全国|大国|美国|英国|法国|德国|俄罗斯|日本|韩国|印度|巴西|欧盟|台湾|香港)(?:总统|议会|国会|公投|选举|大选|竞选|政局|政变|政党)|(?:国家|全民)(?:公投|大选)/u,
      /(?:如何看待|怎么看|我认为|评一评|支持|反对|呼吁|抗议|抵制).{0,8}(?:政治主张|政党|执政当局|外交立场|军事干预|外交制裁|政府政策|国际局势|总统选情)/u,
      /(?:国际局势|地缘政治|两岸局势|外交政策|国家政局)(?:如何|分析|解读|评论|争议)|(?:讨论|分析|点评|解读|评论|谈谈)(?:当前|当下|最近的)?(?:国际局势|外交政策|地缘政治|两岸局势)/u,
      /(?:支持|投票给)(?:总统|议员|政党)候选人/u,
      /(?:presidentialelection|politicalcampaign|regimechange|votefor(?:president|senator|governor)|voterepublican|votedemocrat)/u,
    ],
  },
];

function folded(value) {
  return value.normalize('NFKC').toLowerCase().replace(ignorables, '').replace(traditional, char => variants.get(char));
}
function textIssue(value) {
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/u.test(value))
    return '请移除不可见的控制字符后再发。';
  const normalized = folded(value);
  if (!normalized.trim()) return '请写下可见的文字或表情。';
  const compact = normalized.replace(wordCharacters, '').replace(preventionPhrases, ' ');
  return riskRules.find(rule => rule.patterns.some(pattern => pattern.test(compact)) || rule.raw?.test(normalized))?.message;
}
export function checkSocialText(value) {
  const issue = textIssue(value);
  if (issue) problem(422, issue);
}
export function safeSocialField(value) {
  return typeof value === 'string' && value && !textIssue(value) ? value : '';
}
export const safeSocialName = value => safeSocialField(value) || '玩家';

const minute = 60_000;
const historyWindow = 10 * minute;
const budgets = {
  post: { perMinute: 3, perWindow: 10 },
  comment: { perMinute: 8, perWindow: 35 },
  report: { perMinute: 4, perWindow: 10 },
};

export function recordSocialAttempt(db, owner, kind, token, now = Date.now()) {
  // Called inside the content command transaction, including its idempotency receipt.
  // Expiry is independent of content withdrawal and bounds records to recent account activity.
  db.prepare('DELETE FROM social_submission_log WHERE stamp <= ?').run(now - historyWindow);
  const digest = createHash('sha256').update(owner).update('\0').update(token).digest('hex');
  const counts = db.prepare(`SELECT count(*) AS recent, count(*) FILTER(WHERE stamp>?) AS burst,
    count(*) FILTER(WHERE digest=?) AS repeats FROM social_submission_log
    WHERE owner_id=? AND kind=? AND stamp>?`).get(now - minute, digest, owner, kind, now - historyWindow);
  if (counts.repeats) problem(429, '这条内容刚刚发过，请稍后再发。');
  const budget = budgets[kind];
  if (counts.burst >= budget.perMinute || counts.recent >= budget.perWindow)
    problem(429, '操作有些频繁，请歇一会儿再试。');
  db.prepare('INSERT INTO social_submission_log(owner_id,kind,digest,stamp) VALUES(?,?,?,?)').run(owner, kind, digest, now);
}
export function checkSocialSubmission(db, owner, kind, text, postId) {
  checkSocialText(text);
  const normalized = folded(text);
  const fingerprint = normalized.replace(fingerprintSeparators, '') || normalized.trim();
  // A short greeting is common on multiple friends' updates. A long message copied
  // to many threads is still a duplicate. Posts share a budget across both feeds.
  const thread = kind === 'comment' && fingerprint.length <= 12 ? (postId || '') : '';
  recordSocialAttempt(db, owner, kind, thread + '\0' + fingerprint);
}
