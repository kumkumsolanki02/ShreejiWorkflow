function skillCategoryRank(category = '') {
  const key = String(category || '').toLowerCase().replace(/[^a-z]/g, '');
  if (key === 'highlyskilled' || key === 'highskilled') return 0;
  if (key === 'skilled') return 1;
  if (key === 'semiskilled') return 2;
  if (key === 'unskilled') return 3;
  return 4;
}

function compareBySkillCategory(left = {}, right = {}) {
  const leftCategory = left.skillCategory || '';
  const rightCategory = right.skillCategory || '';
  const rankDiff = skillCategoryRank(leftCategory) - skillCategoryRank(rightCategory);
  if (rankDiff !== 0) return rankDiff;
  const leftName = String(left.name ?? left.employeeName ?? '');
  const rightName = String(right.name ?? right.employeeName ?? '');
  const nameDiff = leftName.localeCompare(rightName);
  if (nameDiff !== 0) return nameDiff;
  return String(left._id ?? left.employeeId ?? '').localeCompare(String(right._id ?? right.employeeId ?? ''));
}

module.exports = { skillCategoryRank, compareBySkillCategory };
