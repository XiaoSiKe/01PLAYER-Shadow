// Lower values sort first within a due date. Existing tasks use the middle value.
export const priorityLabels = ['高', '普通', '低'];
export const normalPriority = 1;

export function validPriority(value) {
  return Number.isInteger(value) && value >= 0 && value < priorityLabels.length;
}
