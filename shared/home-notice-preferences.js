export const noticeFocusDefault = 'balanced';

export const noticeModules = {
  [noticeFocusDefault]: '均衡',
  health: '健康',
  funds: '理财',
  tasks: '待办',
  schedule: '课表',
  goals: '主线',
};

export function resolveNoticeFocus(value) {
  return typeof value === 'string' && Object.hasOwn(noticeModules, value) ? value : noticeFocusDefault;
}
