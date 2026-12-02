export const fundCategories = {
  expense: ['餐饮', '交通', '日用', '学习', '娱乐', '住宿', '医疗', '其他支出'],
  income: ['生活费', '兼职', '奖学金', '退款', '其他收入'],
};

const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
export const yuan = cents => currency.format(cents / 100);

export function fundsCoverageLabel(funds) {
  const days = funds.availableCents / funds.dailyCents;
  if (days <= 0) return '生活费余额已用完';
  if (days < 1) return '生活费不足 1 天';
  return '生活费约够 ' + Number(days.toFixed(1)) + ' 天';
}
