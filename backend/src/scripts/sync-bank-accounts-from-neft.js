/**
 * Repair Employee.bankAccountNumber from NEFT_OUT lines in the bank statement PDF.
 * Only writes when the beneficiary name uniquely maps to one employee.
 * Run: node src/scripts/sync-bank-accounts-from-neft.js --yes
 */
require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
const Employee = require('../models/Employee');
const StatutorySourceUpload = require('../models/StatutorySourceUpload');
const { namesLooselyMatch } = require('../services/statutoryDocumentService');

const MONTH = process.env.STATUTORY_MONTH || '2026-11';

function normalizePersonName(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function compactPersonKey(value) {
  return normalizePersonName(value).replace(/\s+/g, '');
}
function digitsOnly(value) {
  return String(value || '').replace(/\D/g, '');
}

function neftBeneficiaryMatchesEmployee(beneficiary, employee) {
  if (namesLooselyMatch(beneficiary, employee.name)) return true;
  const b = normalizePersonName(beneficiary);
  const bCompact = compactPersonKey(beneficiary);
  const parts = normalizePersonName(employee.name).split(' ').filter(Boolean);
  if (parts.length >= 2) {
    const firstTwo = `${parts[0]} ${parts[1]}`;
    const firstLast = `${parts[0]} ${parts[parts.length - 1]}`;
    if (b.includes(firstTwo) || b.includes(firstLast)) return true;
    if (bCompact.includes(compactPersonKey(firstTwo)) || bCompact.includes(compactPersonKey(firstLast))) return true;
  }
  return false;
}

async function main() {
  if (!process.argv.includes('--yes')) {
    throw new Error('Run with --yes to write bank account numbers onto Employee records.');
  }
  await mongoose.connect(process.env.MONGODB_URI);
  const src = await StatutorySourceUpload.findOne({ docType: 'bank_statement', month: MONTH })
    .select('+file fileName')
    .lean();
  if (!src?.file) throw new Error(`No bank_statement source for ${MONTH}`);

  const pdfParse = require('pdf-parse');
  let text = '';
  await pdfParse(src.file.buffer || src.file, {
    pagerender: async (pageData) => {
      const content = await pageData.getTextContent();
      text += `${(content.items || []).map((item) => String(item.str || '')).join(' ')} `;
      return '';
    },
  });
  const compact = text.replace(/\s+/g, ' ');
  const neftRegex = /NEFT_OUT:[^/]*\/([^/]*)\/[A-Z]{4}0[A-Z0-9]{6}\/([0-9]{9,18})/gi;
  const byAccount = new Map();
  let match;
  while ((match = neftRegex.exec(compact))) {
    const name = normalizePersonName(match[1] || '');
    const account = digitsOnly(match[2]);
    if (!name || account.length < 9) continue;
    if (!byAccount.has(account)) byAccount.set(account, name);
  }

  const employees = await Employee.find({ status: 'active', locationId: { $ne: null } })
    .select('_id name bankAccountNumber')
    .lean();

  let updated = 0;
  let skippedAmbiguous = 0;
  for (const [account, beneficiary] of byAccount.entries()) {
    const candidates = employees.filter((employee) => neftBeneficiaryMatchesEmployee(beneficiary, employee));
    if (!candidates.length) continue;
    if (candidates.length > 1) {
      skippedAmbiguous += 1;
      continue;
    }
    const employee = candidates[0];
    if (digitsOnly(employee.bankAccountNumber) === account) continue;
    await Employee.updateOne({ _id: employee._id }, { $set: { bankAccountNumber: account } });
    updated += 1;
  }

  console.log({ month: MONTH, neftAccounts: byAccount.size, updated, skippedAmbiguous });
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error.message || error);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
