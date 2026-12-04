// Lower values sort first within a due date. Ordinary tasks use 1.
export const priorityLabels = ['重要', '普通'];
export const normalPriority = 1;

export function validPriority(value) {
  return Number.isInteger(value) && value >= 0 && value < priorityLabels.length;
}

// Older clients and saved conversation drafts may still send the former low rank.
export function currentPriority(rank) {
  return rank === 2 ? normalPriority : rank;
}
