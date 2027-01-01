const assert = require('node:assert/strict');
const test = require('node:test');

const { compareBySkillCategory, skillCategoryRank } = require('../src/utils/skillCategoryOrder');

test('skill category rank orders Highly Skilled, Skilled, Semi-Skilled, Unskilled then others', () => {
  assert.equal(skillCategoryRank('Highly Skilled'), 0);
  assert.equal(skillCategoryRank('High Skilled'), 0);
  assert.equal(skillCategoryRank('Skilled'), 1);
  assert.equal(skillCategoryRank('Semi-Skilled'), 2);
  assert.equal(skillCategoryRank('Semi Skilled'), 2);
  assert.equal(skillCategoryRank('Unskilled'), 3);
  assert.equal(skillCategoryRank('Un-skilled'), 3);
  assert.equal(skillCategoryRank('Other'), 4);
  assert.equal(skillCategoryRank(''), 4);
});

test('compareBySkillCategory sorts employees by category sequence then alphabetically', () => {
  const employees = [
    { name: 'Zara', skillCategory: 'Un-skilled' },
    { name: 'Mohan', skillCategory: '' },
    { name: 'Deepak', skillCategory: 'Semi-Skilled' },
    { name: 'Ravi', skillCategory: 'Skilled' },
    { name: 'Amit', skillCategory: 'Highly Skilled' },
    { name: 'Bala', skillCategory: 'High Skilled' },
    { name: 'Anil', skillCategory: 'Unskilled' },
    { name: 'Ajay', skillCategory: 'Skilled' },
  ];

  const sorted = [...employees].sort(compareBySkillCategory);
  assert.deepEqual(sorted.map((item) => item.name), [
    'Amit',
    'Bala',
    'Ajay',
    'Ravi',
    'Deepak',
    'Anil',
    'Zara',
    'Mohan',
  ]);
});
