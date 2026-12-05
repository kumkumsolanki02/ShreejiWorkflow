/**
 * Focused statutory matching tests for Law Garden's 4 employees.
 * Run: node src/scripts/test-law-garden-statutory-match.js
 */
require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
const Employee = require('../models/Employee');
const Location = require('../models/Location');
const LocationStatutoryDocument = require('../models/LocationStatutoryDocument');
const StatutorySourceUpload = require('../models/StatutorySourceUpload');
const {
  findMatchesInPage,
  parseEsicMemberRows,
  buildEmployeeIndexes,
  isActivePaidEsicStatus,
} = require('../services/statutoryDocumentService');

const FOCUS = [
  { name: 'Harak Lal Keer', uan: '101985282129', expectEsicIp: '3813255749', expectEsicStatus: 'paid' },
  { name: 'Kishore Singhpanvar', uan: '100649515386', expectEsicIp: '1606078750', expectEsicStatus: 'left_service' },
  { name: 'Manoj Kumar Jena', uan: '101742702568', expectEsicIp: '3813539412', expectEsicStatus: 'paid' },
  { name: 'Sher Bahadur', uan: '100710856750', expectEsicIp: '2810387122', expectEsicStatus: 'paid' },
];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function loadPages(docType) {
  const src = await StatutorySourceUpload.findOne({ docType, month: '2026-11' }).select('+file').lean();
  assert(src?.file, `Missing ${docType} source`);
  const pdfParse = require('pdf-parse');
  const pages = [];
  await pdfParse(src.file.buffer || src.file, {
    pagerender: async (pageData) => {
      const content = await pageData.getTextContent();
      const items = (content.items || []).map((item) => {
        const transform = item.transform || [1, 0, 0, 1, 0, 0];
        const str = String(item.str || '');
        return {
          str,
          x: Number(transform[4]) || 0,
          y: Number(transform[5]) || 0,
          width: Number(item.width) || 8,
          height: Number(item.height) || 10,
        };
      }).filter((item) => item.str && item.str.trim());
      pages.push({ text: items.map((item) => item.str).join(' '), items });
      return '';
    },
  });
  return pages;
}

async function main() {
  await mongoose.connect(process.env.MONGODB_URI);
  const law = await Location.findOne({ name: /Law Garden/i }).lean();
  assert(law, 'Law Garden location missing');

  const focusEmps = [];
  for (const row of FOCUS) {
    const emp = await Employee.findOne({ uan: row.uan }).lean();
    assert(emp, `Employee missing for UAN ${row.uan}`);
    assert(String(emp.locationId) === String(law._id), `${emp.name} not on Law Garden`);
    assert(String(emp.esicNumber || '').replace(/\D/g, '') === row.expectEsicIp,
      `${emp.name} esicNumber expected ${row.expectEsicIp}, got ${emp.esicNumber}`);
    focusEmps.push({ ...row, emp });
    console.log('OK master', {
      name: emp.name,
      uan: emp.uan,
      esic: emp.esicNumber,
      locationId: String(emp.locationId),
      id: String(emp._id),
    });
  }

  const allEmps = await Employee.find({ locationId: { $ne: null }, status: 'active' })
    .select('_id name organizationId locationId uan esicNumber bankAccountNumber')
    .lean();
  const indexes = buildEmployeeIndexes(allEmps);

  // --- ECR: UAN-only, these 4 on page 2 ---
  const ecrPages = await loadPages('epf_ecr');
  const ecrMatches = findMatchesInPage('epf_ecr', ecrPages[1], indexes, { debug: false });
  for (const row of focusEmps) {
    assert(ecrMatches.has(String(row.emp._id)), `ECR page 2 should match ${row.name} by UAN`);
  }
  for (const employee of ecrMatches.values()) {
    if (FOCUS.some((row) => row.uan === String(employee.uan).replace(/\D/g, ''))) {
      assert(String(employee.locationId) === String(law._id), `ECR matched foreign location for ${employee.name}`);
    }
  }
  console.log('OK ECR UAN matches for all 4 on page 2; location isolation holds');

  // --- ESIC row parse + paid vs left_service ---
  const esicPages = await loadPages('esic');
  const allEsicRows = esicPages.flatMap((page, index) => (
    parseEsicMemberRows(page.text).map((row) => ({ ...row, page: index + 1 }))
  ));
  for (const row of focusEmps) {
    const parsed = allEsicRows.find((item) => item.ip === row.expectEsicIp);
    assert(parsed, `ESIC PDF missing IP ${row.expectEsicIp} for ${row.name}`);
    assert(parsed.status === row.expectEsicStatus,
      `${row.name} ESIC status expected ${row.expectEsicStatus}, got ${parsed.status}`);
    console.log('OK ESIC PDF row', {
      pdfName: parsed.pdfName,
      ip: parsed.ip,
      status: parsed.status,
      wages: parsed.wages,
      page: parsed.page,
      dbName: row.emp.name,
    });
  }

  // Name-only must not create matches: wipe esic index simulation by using empty esic on clone
  const noEsicIndexes = buildEmployeeIndexes(allEmps.map((emp) => ({ ...emp, esicNumber: '' })));
  let nameOnlyHits = 0;
  for (const page of esicPages) {
    nameOnlyHits += findMatchesInPage('esic', page, noEsicIndexes, { debug: false }).size;
  }
  assert(nameOnlyHits === 0, `ESIC name-only matching still active (${nameOnlyHits} hits)`);
  console.log('OK ESIC ignores name-only matching');

  // Active paid matches should include Manoj/Harak/Sher and exclude Kishore (left service)
  const paidIds = new Set();
  const leftIds = new Set();
  for (const page of esicPages) {
    const rows = parseEsicMemberRows(page.text);
    for (const row of rows) {
      const employee = indexes.esic.get(row.ip);
      if (!employee) continue;
      if (!FOCUS.some((item) => item.expectEsicIp === row.ip)) continue;
      if (isActivePaidEsicStatus(row.status)) paidIds.add(String(employee._id));
      else leftIds.add(String(employee._id));
    }
    for (const [id] of findMatchesInPage('esic', page, indexes, { debug: false })) {
      if (focusEmps.some((item) => String(item.emp._id) === id)) paidIds.add(id);
    }
  }
  const kishoreId = String(focusEmps.find((row) => /kishore/i.test(row.name)).emp._id);
  assert(!paidIds.has(kishoreId) || leftIds.has(kishoreId), 'Kishore left-service handling failed');
  // findMatchesInPage must exclude Kishore
  let kishoreMatchedAsPaid = false;
  for (const page of esicPages) {
    if (findMatchesInPage('esic', page, indexes, { debug: false }).has(kishoreId)) kishoreMatchedAsPaid = true;
  }
  assert(!kishoreMatchedAsPaid, 'Kishore Left Service was treated as active paid ESIC match');
  for (const row of focusEmps.filter((item) => item.expectEsicStatus === 'paid')) {
    let found = false;
    for (const page of esicPages) {
      if (findMatchesInPage('esic', page, indexes, { debug: false }).has(String(row.emp._id))) found = true;
    }
    assert(found, `Paid ESIC employee ${row.name} not matched by IP`);
  }
  console.log('OK ESIC paid matches exclude Left Service (Kishore)');

  // Location docs must not list other-location employees
  for (const docType of ['epf_ecr', 'esic', 'bank_statement']) {
    const doc = await LocationStatutoryDocument.findOne({
      locationId: law._id,
      month: '2026-11',
      docType,
    }).select('matchedEmployeeIds pageNumbers').lean();
    if (!doc) {
      console.log(`SKIP location doc check for ${docType} (missing)`);
      continue;
    }
    const matched = await Employee.find({ _id: { $in: doc.matchedEmployeeIds || [] } })
      .select('name locationId')
      .lean();
    for (const employee of matched) {
      assert(String(employee.locationId) === String(law._id),
        `${docType} lists foreign employee ${employee.name}`);
    }
    console.log(`OK ${docType} location list is Law Garden only`, matched.map((e) => e.name));
  }

  console.log('\nALL FOCUSED TESTS PASSED');
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error('TEST FAILED:', error.message || error);
  try { await mongoose.disconnect(); } catch (_) { /* ignore */ }
  process.exit(1);
});
