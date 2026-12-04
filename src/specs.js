import { bioLimit, shortBio } from '../shared/profile-bio';
import { fld as f, choices } from './kit';
import { day, wallTime } from './api';
import { METRICS, recordedMetrics, storedMetrics } from './metrics';
import { fundCategories, yuan } from '../shared/funds';
export const names = {
  workout: '训练',
  meal: '餐食',
  water: '饮水',
  sleep: '睡眠',
  steps: '步数',
  heart_rate: '心率',
  rest: '休息',
  health: '健康自评',
  ride: '骑行',
  run: '跑步',
  reading: '阅读',
  study: '学习',
  journal: '日记',
  other: '生活',
  travel: '出行',
  ...Object.fromEntries(METRICS.map(({ key, label }) => [key, label])),
  active: '进行中',
  paused: '已暂停',
  done: '已完成',
  open: '待办',
  readingStatus: '在读',
  finished: '已读完',
  walk: '散步',
  pending: '待确认',
  accepted: '已接受',
  manual: '手记',
  self: '自评',
  rule: '估算',
  hevy: 'Hevy',
  '01player-run': '零一玩家跑步',
  hevy_csv: 'Hevy CSV',
  'hevy-api': 'Hevy 联网记录',
  'hevy-csv': 'Hevy CSV',
  morning: '早上',
  afternoon: '下午',
  evening: '晚上',
  night: '夜间',
  noon: '中午',
};
export const name = (x) => names[x] || x;
const req = (k, l, type = 'text', extra = {}) =>
  f(k, l, type, { required: true, ...extra });
const num = (k, l, max) => f(k, l, 'number', { min: 0, max });
function metricField(metric, value = null) {
  return {
    ...num(metric.key, metric.label + '（0–100）', 100),
    value,
    hint:
      metric.key === 'hunger' ? '0 表示完全不饿，100 表示非常饿。' : undefined,
  };
}
const pairs = (object) => Object.entries(object);
const list = (k, l, rows, needed = false) => {
  const options = choices(rows || []);
  return f(k, l, 'select', {
    options,
    required: needed,
    placeholder: '请选择' + l,
    value: needed && options.length === 1 ? options[0][0] : '',
  });
};
export function taskAssociationFields(d, task) {
  return [
    ['goal', '所属主线', d.goals], ['course', '关联课程', d.courses], ['practice', '关联练习', d.practices],
  ].map(([kind, label, rows]) => {
    const key = kind + 'Id';
    const current = task[key];
    const field = list(key, label, rows);
    if (current && !field.options.some(([id]) => id === current))
      field.options.push([current, task[kind + 'Title'] || current]);
    return field;
  }).concat(f('projectId', '社区项目编号', 'text', { maxLength: 160 }));
}
const select = (k, l, values, value) =>
  f(k, l, 'select', { options: pairs(values), required: true, value });
const note = (k, l) => f(k, l, 'textarea');
const draftActions = new Set([
  'fund-entry',
  'record',
  'edit',
  'health',
  'reflection',
  'journal',
  'goal',
  'decision',
  'course',
  'book',
  'reading',
  'excerpt',
  'skill',
  'practice',
]);
export function specFor(action, s = {}, r = {}) {
  const d = s.domains || {},
    p = s.player || {},
    today = day(p.timezone),
    existing = r.id ? { id: r.id, expectedUpdatedAt: r.updatedAt } : {};
  const localDateTime = (v) => wallTime(v, p.timezone);
  const as = (title, route, fields, map = (b) => b, extra = {}) => ({
    title,
    route,
    fields: fields.map((f) =>
      f.type === 'datetime-local'
        ? { ...f, zone: p.timezone, original: r[f.key] }
        : f,
    ),
    initial: r,
    draftKey:
      p.id && draftActions.has(action)
        ? JSON.stringify([
            p.id,
            action,
            r.id || '',
            r.version ?? r.updatedAt ?? '',
            r.metricKey || r.kind || '',
            r.excerptId || '',
            action === 'fund-entry' ? r.localDate : '',
            action === 'reflection' || action === 'record' ? today : '',
          ])
        : undefined,
    map,
    ...extra,
  });
  const dom = (title, act, fields, map = (b) => b, extra = {}) =>
    as(
      title,
      'domains/' + act,
      fields,
      (b) => ({ ...existing, ...map(b) }),
      extra,
    );
  const commonDate = f('localDate', '发生日期', 'date', { value: today });
  const readingDate = { ...commonDate, required:true, max:today };
  switch (action) {
    case 'vital-sleep':
      return as('记录睡眠', 'health/log', [readingDate, req('minutes', '睡眠时长（分钟）', 'number', {min:1, max:1440, step:1})],
        b => ({kind:'sleep', title:'睡眠', localDate:b.localDate, durationMinutes:Number(b.minutes)}));
    case 'vital-mood':
      return dom('记录情绪', 'journal.add', [readingDate, req('title', '心情', 'text', {maxLength:40, placeholder:'例如，平静'}), note('text','备注')],
        b => ({...b, kind:'mood'}));
    case 'vital-heart':
      return as('记录心率', 'health/log', [readingDate, req('bpm', '心率（次/分）', 'number', {min:1, step:1})],
        b => ({kind:'heart_rate',title:'心率',localDate:b.localDate,details:{bpm:Number(b.bpm)}}));
    case 'vital-steps':
      return as('记录步数', 'health/log', [readingDate, req('steps', '当日累计步数', 'number', {min:0, step:1})],
        b => ({kind:'steps',title:'步数',localDate:b.localDate,details:{steps:Number(b.steps)}}));
    case 'record':
    case 'edit': {
      if (action === 'edit' && r.kind === 'run' && r.sources?.some(source => source.provider === '01player-run'))
        return as('更正跑步记录', 'health/update', [
          req('title', '跑步名称'),
          note('notes', '备注'),
          f('tagText', '标签', 'text', { placeholder: '多个标签用逗号隔开' }),
        ], body => ({
          id: r.id,
          version: r.version,
          title: body.title,
          notes: body.notes || '',
          tags: (body.tagText || '').split(/[,，]/).map(tag => tag.trim()).filter(Boolean),
        }), {initial: {...r, tagText: r.tags?.join('，')}});
      const kind = [
        'workout',
        'meal',
        'water',
        'sleep',
        'rest',
        'health',
        'other',
      ].includes(r.kind)
        ? r.kind
        : 'other';
      const fields = [
        ...(action === 'edit'
          ? []
          : [
              select(
                'kind',
                '记录类别',
                {
                  other: '普通生活记录',
                  workout: '训练',
                  meal: '餐食',
                  water: '饮水',
                  sleep: '睡眠',
                  rest: '休息',
                },
                kind,
              ),
            ]),
        req('title', '记下什么', 'text', {
          placeholder: '例如，和室友去图书馆',
          enterKeyHint: 'done',
          ...(action === 'record'
            ? {
                labelByKind: {
                  workout: '练了什么',
                  meal: '吃了什么',
                  water: '饮水记录',
                  sleep: '睡眠记录',
                  rest: '休息记录',
                },
                placeholderByKind: {
                  workout: '例如，下午练了背',
                  meal: '例如，午饭吃了面',
                  water: '例如，喝了一杯水',
                  sleep: '例如，昨晚睡得很踏实',
                  rest: '例如，午后小憩',
                },
              }
            : {}),
        }),
        commonDate,
        f('period', '大致时段', 'select', {
          options: pairs({
            morning: '早上',
            noon: '中午',
            afternoon: '下午',
            evening: '晚上',
            night: '夜间',
          }),
        }),
        num('durationMinutes', '时长（分钟）', 10080),
        note('notes', '备注'),
        f('tagText', '标签', 'text', { placeholder: '多个标签用逗号隔开' }),
      ];
      if (action === 'record' || r.kind === 'workout')
        fields.push(
          f('exercises', '训练动作与组次', 'exercises', {
            advanced: true,
            when: (v) => (v.kind || r.kind) === 'workout',
            value: r.details?.exercises || [],
          }),
        );
      const rules = [
        ['energyCost', '本次预计消耗的体力值', ['workout', 'ride']],
        ['satietyGain', '本餐预计减少的饥饿值', ['meal']],
        ['energyGain', '本次预计增加的体力值', ['rest', 'sleep']],
        ['recoveryGain', '本次预计增加的恢复值', ['rest', 'sleep']],
      ];
      for (const [key, label, kinds] of rules)
        fields.push({
          ...num(key, label + '（0–100）', 100),
          advanced: true,
          when: (v) => kinds.includes(v.kind || r.kind),
          value: r.details?.[key],
        });
      const editableScores =
        action === 'edit'
          ? recordedMetrics(r.details).filter(
              (m) => r.kind === 'health' || m.value !== null,
            )
          : [];
      for (const m of editableScores) fields.push(metricField(m, m.value));
      if (action === 'edit' && r.kind === 'heart_rate')
        fields.push(req('bpm','心率（次/分）','number',{min:1,step:1,value:r.details.bpm}));
      if (action === 'edit' && r.kind === 'steps')
        fields.push(req('steps','当日累计步数','number',{min:0,step:1,value:r.details.steps}));
      for (const field of fields) {
        if (action === 'record')
          field.advanced = field.key !== 'kind' && field.key !== 'title';
      }
      if (action === 'edit') {
        fields.push(
          f('startedAt', '准确开始时间', 'datetime-local', {
            value: localDateTime(r.startedAt),
            advanced: !r.startedAt,
          }),
        );
        fields.push(
          f('endedAt', '准确结束时间', 'datetime-local', {
            value: localDateTime(r.endedAt),
            advanced: !r.startedAt,
          }),
        );
      }
      return as(
        action === 'edit' ? '更正记录' : '记一件事',
        'health/' + (action === 'edit' ? 'update' : 'log'),
        fields,
        (b) => {
          const {
            tagText,
            exercises,
            energyCost,
            satietyGain,
            energyGain,
            recoveryGain,
            bpm,
            steps,
            life,
            energy,
            hunger,
            recovery,
            ...body
          } = b;
          if (tagText || action === 'edit')
            body.tags = (tagText || '')
              .split(/[,，]/)
              .map((t) => t.trim())
              .filter(Boolean);
          const mods = Object.fromEntries(
            Object.entries({
              energyCost,
              satietyGain,
              energyGain,
              recoveryGain,
              bpm,
              steps,
            }).filter(([, value]) => value != null),
          );
          Object.assign(
            mods,
            storedMetrics({ life, energy, hunger, recovery }, r.details),
          );
          if (action === 'edit') {
            const changes = { ...r.details };
            for (const [key, , kinds] of rules) {
              if (kinds.includes(r.kind)) delete changes[key];
            }
            for (const m of editableScores) delete changes[m.storageKey];
            Object.assign(changes, mods);
            if (exercises) changes.exercises = exercises;
            const patch = { id: r.id, version: r.version };
            const updated = {
              ...body,
              localDate: body.localDate || r.localDate,
              notes: body.notes || '',
              period: body.period || null,
              durationMinutes: body.durationMinutes ?? null,
            };
            updated.startedAt = body.startedAt || null;
            updated.endedAt = body.endedAt || null;
            for (const [key, value] of Object.entries(updated)) {
              if (JSON.stringify(value) !== JSON.stringify(r[key] ?? null)) patch[key] = value;
            }
            const detailKeys = Object.keys({ ...r.details, ...changes });
            if (detailKeys.some((k) => JSON.stringify(changes[k]) !== JSON.stringify(r.details?.[k])))
              patch.details = changes;
            return patch;
          }
          if (exercises?.length) mods.exercises = exercises;
          if (Object.keys(mods).length) body.details = mods;
          return body;
        },
        {
          detailsLabel:
            action === 'record' ? '补充日期、时段与明细' : '补充明细',
          initial: {
            ...r,
            tagText: r.tags?.join('，'),
            startedAt: localDateTime(r.startedAt),
            endedAt: localDateTime(r.endedAt),
          },
        },
      );
    }
    case 'supplies':
      return as(r.version ? '校准余额与每日开销' : '设置起始余额', 'personal/supplies', [
        req('available', '当前可用余额（元）', 'number', { min: -999999999.99, max: 999999999.99, step: 0.01 }),
        req('daily', '每日必要开销（元）', 'number', { min: 0.01, max: 999999999.99, step: 0.01 }),
      ], (values) => ({ ...values, version: r.version ?? 0 }), {
        hint: r.version ? '余额差额会作为校准单独列入流水。每日必要开销用于估算余额还能用几天。'
          : '填入开始记账时手头的钱，再估算每天至少需要多少。起始余额单独列示。',
      });
    case 'fund-entry': {
      const categoryField = kind => req(kind + 'Category', '分类', 'radio', {
        options: fundCategories[kind].map(label => [label, label]),
        value: r.kind === kind ? r.category : fundCategories[kind][0],
        when: values => values.kind === kind,
      });
      return as(r.id ? '修改流水' : '记一笔', 'ledger/save', [
        req('kind', '收支类型', 'radio', { options: [['expense', '支出'], ['income', '收入']], value: 'expense' }),
        req('amount', '金额（元）', 'number', { min: 0.01, max: 999999999.99, step: 0.01, placeholder: '0.00' }),
        categoryField('expense'), categoryField('income'),
        req('localDate', '记账日期', 'date', { max: today, value: today }),
        f('note', '备注（选填）', 'text', { maxLength: 200, placeholder: '例如：食堂午饭' }),
      ], ({ kind, expenseCategory, incomeCategory, ...values }) => ({
        ...values, kind, category: kind === 'income' ? incomeCategory : expenseCategory,
        ...(r.id && { id: r.id, version: r.version }),
      }), { initial: { ...r, amount: r.id ? Math.abs(r.deltaCents) / 100 : '' } });
    }
    case 'fund-delete':
      return as('删除这笔流水？', 'ledger/delete', [], () => ({ id: r.id, version: r.version }), {
        hint: r.localDate + ' · ' + r.category + ' ' + yuan(Math.abs(r.deltaCents)) + '。删除后会同步更新余额和月度收支。',
        submit: '确认删除',
      });
    case 'health': {
      const selected = METRICS.find((metric) => metric.key === r.metricKey);
      return as(
        selected ? '记录' + selected.label : '记录此刻状态',
        'health/log',
        [
          ...(selected ? [selected] : METRICS).map((m) => ({
            ...metricField(m),
            required: !!selected,
          })),
          note('notes', '此刻感受'),
        ],
        (b) => {
          const { notes } = b;
          const details = storedMetrics(b);
          if (!Object.keys(details).length) throw Error('请至少填写一项状态。');
          return {
            kind: 'health',
            title: '健康自评',
            startedAt: new Date().toISOString(),
            notes,
            details,
          };
        },
      );
    }
    case 'reflection':
      return dom(
        '每日思考',
        'reflection.save',
        [
          req(
            'answer',
            Number(wallTime(Date.now(), p.timezone).slice(11, 13)) >= 18
              ? '今天哪件事最值得记住？'
              : '今天，你愿意做哪一件事？',
            'textarea',
          ),
        ],
        (b) => b,
        { hint: '用自己的一句话回答。当天的计划和回顾会引用这句话。' },
      );
    case 'goal':
      return dom(r.id ? '修改主线' : '写下主线', 'goal.save', [
        req('title', '最近你想做成什么？'),
        req('reason', '为什么想做', 'textarea'),
        req('nextStep', '下一步是什么'),
        req('criteria', '怎样算完成'),
        ...(r.id
          ? [
              select(
                'status',
                '状态',
                { active: '进行中', paused: '暂停', done: '完成' },
                r.status,
              ),
            ]
          : []),
      ]);
    case 'decision':
      return dom(
        r.id ? '回看决定' : '记录决定',
        'decision.save',
        [
          req('title', '你在考虑什么？'),
          note('optionsText', '有哪些选项（每行一个）'),
          note('reason', '选择理由'),
          f('choice', '最后的选择'),
          note('nextStep', '下一步试什么'),
          ...(r.evidenceIds?.length ? [select('keepEvidence', '本次比较的记录链接',
            { yes: '关联这 ' + r.evidenceIds.length + ' 条依据', no: '不关联本次依据' }, 'yes')] : []),
          f('reviewDate', '回看日期', 'date'),
          note('result', '后来发生了什么'),
        ],
        (b) => {
          const { optionsText, keepEvidence, ...v } = b;
          return {
            ...v,
            reason: v.reason ?? '', choice: v.choice ?? '', result: v.result ?? '',
            nextStep: v.nextStep ?? '', reviewDate: v.reviewDate ?? '',
            options: (optionsText || '').split(/\n/).map(value => value.trim()).filter(Boolean),
            ...(r.evidenceIds?.length && keepEvidence === 'yes' ? { evidenceIds: r.evidenceIds } : {}),
          };
        },
        { initial: { ...r, optionsText: (r.options || []).join('\n') },
          ...(r.evidenceIds && p.id ? { draftKey: JSON.stringify([p.id, 'decision-comparison', r.id, r.updatedAt, r.title, r.options, r.choice, r.nextStep, r.evidenceIds]) } : {}),
        },
      );
    case 'course':
      return dom(
        '修改计划',
        'course.save',
        [
          req('title', '计划名称'),
          f('important', '优先级', 'importance', { value: String(r.important || 0) }),
          f('location', '教室 / 地点'),
          num('expectedTravelMinutes', '预计路程（分钟）', 1440),
          req('startsAt', '开始时间', 'datetime-local'),
          req('endsAt', '结束时间', 'datetime-local'),
        ],
        (b) => ({
          ...b,
          location: b.location ?? '',
          expectedTravelMinutes: b.expectedTravelMinutes ?? null,
        }),
        {
          initial: {
            ...r,
            startsAt: localDateTime(r.startsAt),
            endsAt: localDateTime(r.endsAt),
          },
        },
      );
    case 'book':
      return dom(r.id ? '编辑书籍' : '添加读物', 'book.save', [
        req('title', '书名或文章标题'),
        select(
          'kind',
          '类型',
          { book: '书籍', article: '文章' },
          r.kind || 'book',
        ),
        f('progress', '书签（页码、章节）'),
        select(
          'status',
          '阅读状态',
          { reading: '在读', finished: '已读完', paused: '搁置' },
          r.status || 'reading',
        ),
      ]);
    case 'reading':
      return dom('记一次阅读', 'reading.add', [
        list('bookId', '读物', d.books, true),
        num('minutes', '实际阅读分钟', 1440),
        f('progress', '读到哪里'),
        note('note', '这次的感想'),
        f('outingId', '出行编号（可选）'),
      ]);
    case 'excerpt':
      return dom('记一条摘录', 'excerpt.add', [
        list('bookId', '读物', d.books, true),
        req('quote', '原文或批注', 'textarea'),
        note('note', '我的想法'),
        list('goalId', '关联主线', d.goals),
      ]);
    case 'skill':
      return dom('新建学习目标', 'skill.save', [
        req('title', '希望学会什么'),
        list('goalId', '关联主线', d.goals),
      ]);
    case 'practice':
      return dom(r.id ? '复习与反馈' : '添加练习', 'practice.add', [
        req('title', '练习内容'),
        list('skillId', '学习目标', d.skills),
        list(
          'excerptId',
          '摘录来源',
          (d.excerpts || []).map((x) => ({ ...x, title: x.quote })),
        ),
        list('courseId', '关联课程', d.courses),
        list('goalId', '关联主线', d.goals),
        note('evidence', '实际完成的作品或证据'),
        f('feedback', '本次掌握程度', 'select', {
          options: pairs({
            again: '还需再练',
            hard: '有困难',
            good: '能完成',
            easy: '很熟练',
          }),
        }),
      ]);
    case 'journal':
      return dom('写下今天', 'journal.add', [
        req('title', '标题'),
        select(
          'kind',
          '类别',
          {
            journal: '日记',
            mood: '心情',
            expense: '消费',
            memory: '回忆',
            photo: '照片说明',
            other: '其他',
          },
          'journal',
        ),
        note('text', '正文'),
      ]);
    case 'direction':
      return as('人生方向', 'profile/save', [
        f('lifeDirection', '长期想走向哪里', 'textarea', {
          value: p.preferences?.lifeDirection || '', maxLength: 500,
          placeholder: '例如，成为能独立完成社区调研的设计师',
        }),
      ], ({ lifeDirection }) => ({ preferences: { lifeDirection: lifeDirection || '' } }));
    case 'avatar':
      return as(
        '编辑玩家资料',
        'profile/save',
        [
          f('nickname', '玩家昵称', 'text', {
            value: p.avatar?.nickname || '',
            maxLength: 36,
          }),
          f('bio', '个人简介（最多 ' + bioLimit + ' 字）', 'textarea', { value: shortBio(p.preferences?.bio), normalizeText: shortBio, placeholder: '最多 ' + bioLimit + ' 个字' }),
        ],
        ({ nickname = '', bio = '' }) => ({ avatar: { nickname },
          ...(bio !== shortBio(p.preferences?.bio) && { preferences: { bio } }) }),
      );
    case 'preferences':
      return as(
        '生活偏好',
        'profile/save',
        [
          req('timezone', '所在地时区', 'text', {
            value:
              p.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
          }),
          f('restTime', '习惯就寝时间', 'time', {
            value: p.preferences?.restTime || '',
          }),
        ],
        (b) => ({
          timezone: b.timezone,
          preferences: { restTime: b.restTime || '' },
        }),
      );
    case 'hevy':
      return as(
        '连接 Hevy 训练账户',
        'connections/connect',
        [req('apiKey', '个人 API Key', 'password', { autoComplete: 'off' })],
        (b) => b,
        {
          hint: '只读取你授权的训练。连接成功后，回到这里可检查上次同步时间。',
          submit: '验证并连接',
        },
      );
    default:
      throw Error('未识别的表单');
  }
}
