/**
 * Repair Employee.esicNumber from the uploaded ESIC source PDF.
 * Matches PDF IP → employee only when the normalized PDF name uniquely maps to one DB employee.
 * Run: node src/scripts/sync-esic-ips-from-pdf.js --yes
 */
require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
const Employee = require('../models/Employee');
const StatutorySourceUpload = require('../models/StatutorySourceUpload');
const {
  parseEsicMemberRows,
  namesLooselyMatch,
} = require('../services/statutoryDocumentService');

const MONTH = process.env.STATUTORY_MONTH || '2026-11';

function compactPersonKey(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z]+/g, '');
}

async function main() {
  if (!process.argv.includes('--yes')) {
    throw new Error('Run with --yes to write ESIC IP numbers onto Employee records.');
  }
  if (!process.env.MONGODB_URI) throw new Error('Set MONGODB_URI before running.');

  await mongoose.connect(process.env.MONGODB_URI);
  const src = await StatutorySourceUpload.findOne({ docType: 'esic', month: MONTH })
    .select('+file fileName')
    .lean();
  if (!src?.file) throw new Error(`No ESIC source upload for ${MONTH}`);

  const pdfParse = require('pdf-parse');
  const buf = src.file.buffer || src.file;
  const pages = [];
  await pdfParse(buf, {
    pagerender: async (pageData) => {
      const content = await pageData.getTextContent();
      pages.push((content.items || []).map((item) => String(item.str || '')).join(' '));
      return '';
    },
  });

  const pdfRows = [];
  for (let i = 0; i < pages.length; i += 1) {
    for (const row of parseEsicMemberRows(pages[i])) {
      pdfRows.push({ ...row, page: i + 1 });
    }
  }

  const employees = await Employee.find({ status: 'active' })
    .select('_id name esicNumber uan locationId')
    .lean();

  const byCompact = new Map();
  for (const employee of employees) {
    const key = compactPersonKey(employee.name);
    if (!key) continue;
    if (!byCompact.has(key)) byCompact.set(key, []);
    byCompact.get(key).push(employee);
  }

  let updated = 0;
  let skippedAmbiguous = 0;
  let skippedNoEmployee = 0;
  const focus = [];

  for (const row of pdfRows) {
    const key = compactPersonKey(row.pdfName);
    // Exact compact-name only. Loose/partial names (e.g. "MANOJ KUMAR") are too dangerous for IP writes.
    let candidates = byCompact.get(key) || [];
    if (!candidates.length) {
      // Allow one-way containment only when PDF name is longer/equal and uniquely identifies a DB employee.
      const loose = employees.filter((employee) => {
        const dbKey = compactPersonKey(employee.name);
        return dbKey.length >= 10
          && key.length >= dbKey.length
          && namesLooselyMatch(row.pdfName, employee.name);
      });
      candidates = loose;
    }
    if (!candidates.length) {
      skippedNoEmployee += 1;
      continue;
    }
    if (candidates.length > 1) {
      skippedAmbiguous += 1;
      continue;
    }
    const employee = candidates[0];
    if (String(employee.esicNumber || '').replace(/\D/g, '') === row.ip) continue;
    await Employee.updateOne({ _id: employee._id }, { $set: { esicNumber: row.ip } });
    updated += 1;
    if (/kishore|harak|manoj kumar jena|sher bahadur/i.test(employee.name)) {
      focus.push({
        employee: employee.name,
        oldEsic: employee.esicNumber,
        newEsic: row.ip,
        pdfName: row.pdfName,
        pdfStatus: row.status,
        page: row.page,
      });
    }
  }

  console.log({
    month: MONTH,
    source: src.fileName,
    pdfRows: pdfRows.length,
    updated,
    skippedAmbiguous,
    skippedNoEmployee,
    focus,
  });
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error.message || error);
  try { await mongoose.disconnect(); } catch (_) { /* ignore */ }
  process.exit(1);
});
