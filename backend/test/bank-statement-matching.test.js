const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument, StandardFonts } = require('pdf-lib');

const {
  MATCH_STATUS,
  REVIEW_STATUS,
  MATCHING_METHOD,
  normalizeAccountNumber,
  normalizeIFSC,
  normalizeName,
  parseBankTransactionText,
  buildBankEmployeeIndex,
  matchBankTransaction,
  matchBankStatementPage,
  highlightRectsForBankStatementPage,
} = require('../src/services/bankStatementMatchingService');
const {
  extractPageTexts,
  loadSourcePdf,
  buildLocationPdf,
} = require('../src/services/statutoryDocumentService');
const {
  buildClonedBankStatementPdfBuffer,
} = require('../src/services/bankStatementClonePdfService');

function makeEmployee(overrides = {}) {
  return {
    _id: overrides._id || 'emp-1',
    organizationId: overrides.organizationId || 'org-1',
    locationId: overrides.locationId || 'loc-1',
    locationName: overrides.locationName || 'Malikhera',
    name: overrides.name || 'Rahul Kumar',
    bankAccountNumber: overrides.bankAccountNumber ?? '123456789012',
    bankRoutingCode: overrides.bankRoutingCode ?? 'SBIN0001234',
    phone: overrides.phone || '',
    aadhaarNumber: overrides.aadhaarNumber || '',
    status: overrides.status || 'active',
  };
}

/**
 * Helper to create a real multi-page bank statement PDF in memory using pdf-lib.
 * Each page is an array of { x, y, text, size? } entries.
 */
async function createTestBankPdf(pagesSpec) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const entries of pagesSpec) {
    const page = doc.addPage([595, 842]);
    for (const entry of entries) {
      page.drawText(entry.text, {
        x: entry.x,
        y: entry.y,
        size: entry.size || 9,
        font,
      });
    }
  }
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

// ---------------------------------------------------------------------------
// 1. Exact account + IFSC match (including leading zeros preserved as strings)
// ---------------------------------------------------------------------------
test('1. Exact account + IFSC match confirms single employee and preserves leading zeros', () => {
  const empA = makeEmployee({
    _id: 'emp-a',
    name: 'Rahul Kumar',
    bankAccountNumber: '001234567890',
    bankRoutingCode: 'sbin0001234',
  });
  const empB = makeEmployee({
    _id: 'emp-b',
    name: 'Rahul Kumar',
    bankAccountNumber: '1234567890', // different because leading zeros differ
    bankRoutingCode: 'SBIN0001234',
  });

  assert.equal(normalizeAccountNumber(' 0012-3456 7890 '), '001234567890');
  assert.equal(normalizeIFSC(' sbin 0001234 '), 'SBIN0001234');

  const index = buildBankEmployeeIndex([empA, empB]);
  const res = matchBankTransaction({
    beneficiary: 'RAHUL KUMAR',
    accountNumber: '0012 3456 7890',
    ifsc: 'sbin0001234',
    amount: 15000,
  }, index);

  assert.equal(res.status, MATCH_STATUS.EXACT_MATCH);
  assert.equal(res.matchedEmployeeId, 'emp-a');
  assert.equal(res.matchingLevel, 1);
  assert.equal(res.matchingMethod, MATCHING_METHOD.EXACT_ACCOUNT_IFSC);
  assert.equal(res.matchedAccountNumber, '001234567890');
  assert.equal(res.matchedIFSC, 'SBIN0001234');
  assert.equal(res.reviewStatus, REVIEW_STATUS.CONFIRMED);
});

// ---------------------------------------------------------------------------
// 2. Same name, different account numbers
// ---------------------------------------------------------------------------
test('2. Same name with different account numbers matches ONLY the exact account owner', () => {
  const empA = makeEmployee({
    _id: 'emp-a',
    name: 'Rahul Kumar',
    locationId: 'loc-malikhera',
    locationName: 'Malikhera',
    bankAccountNumber: '123456789012',
    bankRoutingCode: 'SBIN0001234',
  });
  const empB = makeEmployee({
    _id: 'emp-b',
    name: 'Rahul Kumar',
    locationId: 'loc-other',
    locationName: 'Another Location',
    bankAccountNumber: '987654321012',
    bankRoutingCode: 'PUNB0001234',
  });

  const index = buildBankEmployeeIndex([empA, empB]);
  const res = matchBankTransaction({
    beneficiary: 'Rahul Kumar',
    accountNumber: '123456789012',
    ifsc: 'SBIN0001234',
  }, index);

  assert.equal(res.status, MATCH_STATUS.EXACT_MATCH);
  assert.equal(res.matchedEmployeeId, 'emp-a');
  assert.notEqual(res.matchedEmployeeId, 'emp-b');
});

// ---------------------------------------------------------------------------
// 3. Same name, different locations
// ---------------------------------------------------------------------------
test('3. Same name with different locations disambiguates ONLY with reliable location + supporting evidence', () => {
  const empA = makeEmployee({
    _id: 'emp-a',
    name: 'Rahul Kumar',
    locationId: 'loc-malikhera',
    locationName: 'Malikhera',
    bankAccountNumber: '123456789012',
    bankRoutingCode: 'SBIN0001234',
    phone: '9876543210',
  });
  const empB = makeEmployee({
    _id: 'emp-b',
    name: 'Rahul Kumar',
    locationId: 'loc-ahmedabad',
    locationName: 'Ahmedabad',
    bankAccountNumber: '987654321099',
    bankRoutingCode: 'PUNB0001234',
    phone: '9123456789',
  });

  const wages = new Map([['emp-a', 14500], ['emp-b', 16200]]);
  const index = buildBankEmployeeIndex([empA, empB], { wages });

  // With reliable location + supporting evidence (wage / last4) -> Level 3 EXACT_MATCH
  const resWithLocationAndSupport = matchBankTransaction({
    beneficiary: 'Rahul Kumar',
    location: 'Malikhera',
    amount: 14500,
  }, index);
  assert.equal(resWithLocationAndSupport.status, MATCH_STATUS.EXACT_MATCH);
  assert.equal(resWithLocationAndSupport.matchedEmployeeId, 'emp-a');
  assert.equal(resWithLocationAndSupport.matchingLevel, 3);
  assert.equal(resWithLocationAndSupport.matchingMethod, MATCHING_METHOD.NAME_LOCATION_SUPPORTING);

  // Without location -> REVIEW_REQUIRED (never picks first employee)
  const resWithoutLocation = matchBankTransaction({
    beneficiary: 'Rahul Kumar',
    amount: 14500,
  }, index);
  assert.equal(resWithoutLocation.status, MATCH_STATUS.REVIEW_REQUIRED);
  assert.equal(resWithoutLocation.matchedEmployeeId, null);
  assert.deepEqual(resWithoutLocation.candidateEmployeeIds.sort(), ['emp-a', 'emp-b']);
});

// ---------------------------------------------------------------------------
// 4. Uppercase and lowercase name variations
// ---------------------------------------------------------------------------
test('4. Uppercase and lowercase name variations normalize identically without mutating display name', () => {
  assert.equal(normalizeName('RAHUL KUMAR'), 'rahul kumar');
  assert.equal(normalizeName('Rahul Kumar'), 'rahul kumar');
  assert.equal(normalizeName('rahul kumar'), 'rahul kumar');

  const emp = makeEmployee({
    _id: 'emp-case',
    name: 'Rahul Kumar',
    locationName: 'Malikhera',
    bankAccountNumber: '555566667777',
    bankRoutingCode: 'SBIN0001234',
  });
  const wages = new Map([['emp-case', 12000]]);
  const index = buildBankEmployeeIndex([emp], { wages });

  const res = matchBankTransaction({
    beneficiary: 'RAHUL KUMAR',
    location: 'malikhera',
    amount: 12000,
  }, index);

  assert.equal(res.status, MATCH_STATUS.EXACT_MATCH);
  assert.equal(res.matchedEmployeeId, 'emp-case');
  assert.equal(emp.name, 'Rahul Kumar'); // original display name preserved
});

// ---------------------------------------------------------------------------
// 5. Extra spaces in names
// ---------------------------------------------------------------------------
test('5. Extra spaces and punctuation in names normalize cleanly', () => {
  assert.equal(normalizeName('   rahul    kumar  '), 'rahul kumar');
  assert.equal(normalizeName('Rahul,  Kumar.'), 'rahul kumar');

  const emp = makeEmployee({
    _id: 'emp-spaces',
    name: 'Rahul Kumar',
    locationName: 'Malikhera',
    bankAccountNumber: '111122223333',
  });
  const wages = new Map([['emp-spaces', 13500]]);
  const index = buildBankEmployeeIndex([emp], { wages });

  const res = matchBankTransaction({
    beneficiary: '  rahul    kumar   ',
    location: '  MALIKHERA ',
    amount: 13500,
  }, index);

  assert.equal(res.status, MATCH_STATUS.EXACT_MATCH);
  assert.equal(res.matchedEmployeeId, 'emp-spaces');
});

// ---------------------------------------------------------------------------
// 6. Duplicate normalized names
// ---------------------------------------------------------------------------
test('6. Duplicate normalized names without disambiguating account/location go to REVIEW_REQUIRED', () => {
  const emp1 = makeEmployee({ _id: 'emp-1', name: 'RAHUL KUMAR', locationName: 'Malikhera', bankAccountNumber: '111111111111' });
  const emp2 = makeEmployee({ _id: 'emp-2', name: ' rahul   kumar ', locationName: 'Malikhera', bankAccountNumber: '222222222222' });
  const index = buildBankEmployeeIndex([emp1, emp2]);

  const res = matchBankTransaction({
    beneficiary: 'Rahul Kumar',
    location: 'Malikhera',
  }, index);

  assert.equal(res.status, MATCH_STATUS.REVIEW_REQUIRED);
  assert.equal(res.matchedEmployeeId, null);
  assert.equal(res.reviewStatus, REVIEW_STATUS.PENDING_REVIEW);
  assert.deepEqual(res.candidateEmployeeIds.sort(), ['emp-1', 'emp-2']);
});

// ---------------------------------------------------------------------------
// 7. Same last four account digits
// ---------------------------------------------------------------------------
test('7. Multiple employees with the same last four account digits are never auto-confirmed', () => {
  const emp1 = makeEmployee({ _id: 'emp-1', name: 'Amit Patel', bankAccountNumber: '100000001125' });
  const emp2 = makeEmployee({ _id: 'emp-2', name: 'Vijay Shah', bankAccountNumber: '200000001125' });
  const index = buildBankEmployeeIndex([emp1, emp2]);

  const res = matchBankTransaction({
    rawText: '05/11/2026 IMPS/To:XXXX1125 15,000.00',
  }, index);

  assert.equal(res.status, MATCH_STATUS.REVIEW_REQUIRED);
  assert.equal(res.matchingLevel, 4);
  assert.equal(res.matchingMethod, MATCHING_METHOD.MASKED_ACCOUNT_REVIEW);
  assert.equal(res.matchedEmployeeId, null);
  assert.deepEqual(res.candidateEmployeeIds.sort(), ['emp-1', 'emp-2']);
});

// ---------------------------------------------------------------------------
// 8. Masked account numbers
// ---------------------------------------------------------------------------
test('8. Masked account number (To:XXXX1125) alone never auto-confirms even with one employee', () => {
  const emp = makeEmployee({ _id: 'emp-1', name: 'Suresh Verma', bankAccountNumber: '100000001125' });
  const index = buildBankEmployeeIndex([emp]);

  const res = matchBankTransaction({
    rawText: '05/11/2026 TRANSFER To:XXXX1125 12,500.00',
  }, index);

  assert.equal(res.status, MATCH_STATUS.REVIEW_REQUIRED);
  assert.equal(res.matchingLevel, 4);
  assert.equal(res.matchingMethod, MATCHING_METHOD.MASKED_ACCOUNT_REVIEW);
  assert.equal(res.matchedEmployeeId, null);
});

// ---------------------------------------------------------------------------
// 9. Missing IFSC
// ---------------------------------------------------------------------------
test('9. Exact full account number with missing IFSC confirms at Level 2 when owner is unique', () => {
  const emp = makeEmployee({
    _id: 'emp-1',
    name: 'Deepak Joshi',
    bankAccountNumber: '492702010017573',
    bankRoutingCode: 'UBIN0549274',
  });
  const index = buildBankEmployeeIndex([emp]);

  const res = matchBankTransaction({
    beneficiary: 'DEEPAK JOSHI',
    accountNumber: '492702010017573',
    ifsc: '',
  }, index);

  assert.equal(res.status, MATCH_STATUS.EXACT_MATCH);
  assert.equal(res.matchedEmployeeId, 'emp-1');
  assert.equal(res.matchingLevel, 2);
  assert.equal(res.matchingMethod, MATCHING_METHOD.EXACT_ACCOUNT_ONLY);
  assert.equal(res.matchedAccountNumber, '492702010017573');
  assert.equal(res.matchedIFSC, null);
});

// ---------------------------------------------------------------------------
// 10. Missing full account number
// ---------------------------------------------------------------------------
test('10. Missing full account number never auto-confirms on name alone', () => {
  const emp = makeEmployee({
    _id: 'emp-1',
    name: 'Kiran Desai',
    locationName: 'Law Garden',
    bankAccountNumber: '492702010099999',
  });
  const index = buildBankEmployeeIndex([emp]);

  const res = matchBankTransaction({
    beneficiary: 'Kiran Desai',
    accountNumber: '',
    ifsc: '',
  }, index);

  assert.equal(res.status, MATCH_STATUS.REVIEW_REQUIRED);
  assert.equal(res.matchedEmployeeId, null);
  assert.equal(res.reviewStatus, REVIEW_STATUS.PENDING_REVIEW);
});

// ---------------------------------------------------------------------------
// 11. Conflicting account number and employee name
// ---------------------------------------------------------------------------
test('11. Unique name confirms even when statement account differs from master (outdated bank details)', () => {
  const emp = makeEmployee({
    _id: 'emp-1',
    name: 'Rahul Kumar',
    locationName: 'Malikhera',
    bankAccountNumber: '123456789012',
    bankRoutingCode: 'SBIN0001234',
  });
  const index = buildBankEmployeeIndex([emp]);

  // Statement has Rahul Kumar's name, but a DIFFERENT full account number (common after NEFT changes).
  // Unique name is confirmed so Get All Documents / cloned bank statement can include the page.
  const res = matchBankTransaction({
    beneficiary: 'Rahul Kumar',
    accountNumber: '999988887777',
    ifsc: 'SBIN0001234',
    location: 'Malikhera',
  }, index);

  assert.equal(res.status, MATCH_STATUS.EXACT_MATCH);
  assert.equal(res.matchedEmployeeId, 'emp-1');
  assert.equal(res.reviewStatus, REVIEW_STATUS.CONFIRMED);

  // IFSC conflict on same account number when beneficiary name does NOT confirm the owner
  const resIfscConflict = matchBankTransaction({
    beneficiary: 'Unknown Vendor',
    accountNumber: '123456789012',
    ifsc: 'HDFC0009999',
  }, index);
  assert.equal(resIfscConflict.status, MATCH_STATUS.REVIEW_REQUIRED);
  assert.equal(resIfscConflict.matchedEmployeeId, null);
});

// ---------------------------------------------------------------------------
// 12. Multiple employees with the same bank account
// ---------------------------------------------------------------------------
test('12. Multiple employees sharing the same bank account are sent to REVIEW_REQUIRED', () => {
  const emp1 = makeEmployee({ _id: 'emp-1', name: 'Ramesh Bhai', bankAccountNumber: '123456789012', bankRoutingCode: 'SBIN0001234' });
  const emp2 = makeEmployee({ _id: 'emp-2', name: 'Suresh Bhai', bankAccountNumber: '123456789012', bankRoutingCode: 'SBIN0001234' });
  const index = buildBankEmployeeIndex([emp1, emp2]);

  const resWithIfsc = matchBankTransaction({
    beneficiary: 'Ramesh Bhai',
    accountNumber: '123456789012',
    ifsc: 'SBIN0001234',
  }, index);
  assert.equal(resWithIfsc.status, MATCH_STATUS.REVIEW_REQUIRED);
  assert.equal(resWithIfsc.matchedEmployeeId, null);
  assert.deepEqual(resWithIfsc.candidateEmployeeIds.sort(), ['emp-1', 'emp-2']);

  const resNoIfsc = matchBankTransaction({
    beneficiary: 'Ramesh Bhai',
    accountNumber: '123456789012',
  }, index);
  assert.equal(resNoIfsc.status, MATCH_STATUS.REVIEW_REQUIRED);
  assert.equal(resNoIfsc.matchedEmployeeId, null);
});

// ---------------------------------------------------------------------------
// 13. Fuzzy name match without account confirmation
// ---------------------------------------------------------------------------
test('13. Fuzzy name match generates candidate(s) in REVIEW_REQUIRED and NEVER auto-confirms', () => {
  const emp = makeEmployee({
    _id: 'emp-1',
    name: 'Rahul Kumar',
    locationName: 'Malikhera',
    bankAccountNumber: '123456789012',
  });
  const index = buildBankEmployeeIndex([emp]);

  const res = matchBankTransaction({
    beneficiary: 'Rhaul Kumr', // minor spelling / OCR error
    location: 'Malikhera',
  }, index);

  assert.equal(res.status, MATCH_STATUS.REVIEW_REQUIRED);
  assert.equal(res.matchingLevel, 5);
  assert.equal(res.matchingMethod, MATCHING_METHOD.FUZZY_NAME_CANDIDATE);
  assert.equal(res.matchedEmployeeId, null);
  assert.deepEqual(res.candidateEmployeeIds, ['emp-1']);
});

// ---------------------------------------------------------------------------
// 14. Non-employee bank transaction
// ---------------------------------------------------------------------------
test('14. Non-employee bank transactions are classified as NON_EMPLOYEE_TRANSACTION', () => {
  const emp = makeEmployee({ _id: 'emp-1', name: 'Rahul Kumar', bankAccountNumber: '123456789012' });
  const index = buildBankEmployeeIndex([emp]);

  for (const rawText of [
    '02/11/2026 SMS CHARGES Q3 17.70 2,40,000.00',
    '03/11/2026 NEFT CHARGES + GST 5.90 2,39,994.10',
    '04/11/2026 ATM CASH WITHDRAWAL 5,000.00 2,34,994.10',
    '05/11/2026 INTEREST CREDITED 1,240.00 2,36,234.10',
  ]) {
    const res = matchBankTransaction({ rawText }, index);
    assert.equal(res.status, MATCH_STATUS.NON_EMPLOYEE_TRANSACTION, `Expected NON_EMPLOYEE for: ${rawText}`);
    assert.equal(res.matchedEmployeeId, null);
    assert.equal(res.reviewStatus, REVIEW_STATUS.IGNORED_NON_EMPLOYEE);
  }
});

// ---------------------------------------------------------------------------
// 15. Transaction description spanning multiple PDF lines (Real PDF test)
// ---------------------------------------------------------------------------
test('15. Wrapped multi-line PDF transaction is grouped into one row with full-row bounding box', async () => {
  const emp = makeEmployee({
    _id: 'emp-sher',
    name: 'Sher Bahadur Singh',
    bankAccountNumber: '492702010017573',
    bankRoutingCode: 'UBIN0549274',
  });
  const index = buildBankEmployeeIndex([emp]);

  const pdfBuffer = await createTestBankPdf([[
    { x: 30, y: 780, text: 'Date' },
    { x: 100, y: 780, text: 'Particulars' },
    { x: 430, y: 780, text: 'Withdrawal' },
    { x: 510, y: 780, text: 'Balance' },
    // Transaction 1 wrapped across 3 lines
    { x: 30, y: 740, text: '01/11/2026' },
    { x: 100, y: 740, text: 'NEFT_OUT:PUNBH26305123456/SHER BAHADUR' },
    { x: 430, y: 740, text: '15,000.00' },
    { x: 510, y: 740, text: '2,45,000.00' },
    { x: 100, y: 726, text: 'SINGH/UBIN0549274/' },
    { x: 100, y: 712, text: '492702010017573' },
    // Unrelated row below
    { x: 30, y: 680, text: '02/11/2026' },
    { x: 100, y: 680, text: 'SMS CHARGES' },
    { x: 430, y: 680, text: '17.70' },
    { x: 510, y: 680, text: '2,44,982.30' },
  ]]);

  const pages = await extractPageTexts(pdfBuffer);
  const pageResult = matchBankStatementPage(pages[0], index, { pageIndex: 0, pageWidth: 595, pageHeight: 842 });

  assert.equal(pageResult.exactMatches.length, 1);
  assert.equal(pageResult.nonEmployee.length, 1);
  assert.equal(pageResult.highlightRects.length, 1);

  const rect = pageResult.highlightRects[0];
  // Must span vertically across all 3 wrapped lines (from y~712 up to y~740+height)
  assert.ok(rect.y <= 712, `Expected rect.y (${rect.y}) <= 712`);
  assert.ok(rect.y + rect.height >= 748, `Expected rect top (${rect.y + rect.height}) >= 748`);
  // Must span horizontally across the complete row (date/description through amount/balance)
  assert.ok(rect.x <= 30, `Expected rect.x (${rect.x}) <= 30`);
  assert.ok(rect.x + rect.width >= 510, `Expected rect right (${rect.x + rect.width}) >= 510`);
  // Must NOT overlap the unrelated row below (y=680..690)
  assert.ok(rect.y > 692, `Expected rect.y (${rect.y}) > 692 so unrelated row is untouched`);
});

// ---------------------------------------------------------------------------
// 16. Multiple transactions on the same PDF page (only EXACT_MATCH highlighted)
// ---------------------------------------------------------------------------
test('16. Multiple transactions on one PDF page highlight ONLY confirmed EXACT_MATCH rows', async () => {
  const empRahulA = makeEmployee({
    _id: 'emp-rahul-a',
    name: 'Rahul Kumar',
    locationId: 'loc-1',
    locationName: 'Malikhera',
    bankAccountNumber: '123456789012',
    bankRoutingCode: 'SBIN0001234',
  });
  const empRahulB = makeEmployee({
    _id: 'emp-rahul-b',
    name: 'Rahul Kumar',
    locationId: 'loc-2',
    locationName: 'Baroda',
    bankAccountNumber: '987654321012',
    bankRoutingCode: 'PUNB0001234',
  });
  const index = buildBankEmployeeIndex([empRahulA, empRahulB]);

  const pdfBuffer = await createTestBankPdf([[
    // Row 1: EXACT_MATCH -> Rahul A
    { x: 30, y: 740, text: '01/11/2026' },
    { x: 100, y: 740, text: 'NEFT_OUT:REF1/RAHUL KUMAR/SBIN0001234/123456789012' },
    { x: 450, y: 740, text: '14,000.00' },
    // Row 2: REVIEW_REQUIRED -> Masked account only
    { x: 30, y: 700, text: '02/11/2026' },
    { x: 100, y: 700, text: 'IMPS/To:XXXX9012/RAHUL KUMAR' },
    { x: 450, y: 700, text: '14,000.00' },
    // Row 3: NON_EMPLOYEE_TRANSACTION
    { x: 30, y: 660, text: '03/11/2026' },
    { x: 100, y: 660, text: 'NEFT CHARGES GST' },
    { x: 450, y: 660, text: '5.90' },
    // Row 4: UNMATCHED external vendor
    { x: 30, y: 620, text: '04/11/2026' },
    { x: 100, y: 620, text: 'NEFT_OUT:REF4/ACME SUPPLIERS/HDFC0000123/555544443333' },
    { x: 450, y: 620, text: '25,000.00' },
  ]]);

  const pages = await extractPageTexts(pdfBuffer);
  const pageResult = matchBankStatementPage(pages[0], index, { pageIndex: 0, pageWidth: 595, pageHeight: 842 });

  assert.equal(pageResult.exactMatches.length, 1);
  assert.equal(pageResult.exactMatches[0].matchedEmployeeId, 'emp-rahul-a');
  assert.equal(pageResult.reviewRequired.length, 1);
  assert.equal(pageResult.nonEmployee.length, 1);
  assert.equal(pageResult.unmatched.length, 1);
  assert.equal(pageResult.highlightRects.length, 1);

  // Location B (empRahulB) should get ZERO highlights on this page despite identical name!
  const rectsForRahulB = highlightRectsForBankStatementPage(pages[0], [empRahulB], index);
  assert.equal(rectsForRahulB.length, 0);
});

// ---------------------------------------------------------------------------
// 17. One employee receiving multiple transactions
// ---------------------------------------------------------------------------
test('17. One employee receiving multiple transactions has every confirmed row highlighted', async () => {
  const emp = makeEmployee({
    _id: 'emp-multi',
    name: 'Manoj Kumar Jena',
    bankAccountNumber: '492702010011223',
    bankRoutingCode: 'UBIN0549274',
  });
  const index = buildBankEmployeeIndex([emp]);

  const pdfBuffer = await createTestBankPdf([[
    { x: 30, y: 740, text: '01/11/2026' },
    { x: 100, y: 740, text: 'NEFT_OUT:REF1/MANOJ KUMAR JENA/UBIN0549274/492702010011223' },
    { x: 450, y: 740, text: '12,000.00' },
    { x: 30, y: 700, text: '15/11/2026' },
    { x: 100, y: 700, text: 'NEFT_OUT:REF2/MANOJ KUMAR JENA/UBIN0549274/492702010011223' },
    { x: 450, y: 700, text: '3,000.00' },
  ]]);

  const pages = await extractPageTexts(pdfBuffer);
  const pageResult = matchBankStatementPage(pages[0], index, { pageIndex: 0, pageWidth: 595, pageHeight: 842 });

  assert.equal(pageResult.exactMatches.length, 2);
  assert.equal(pageResult.highlightRects.length, 2);
  assert.ok(pageResult.exactMatches.every((tx) => tx.matchedEmployeeId === 'emp-multi'));
});

// ---------------------------------------------------------------------------
// 18. Same employee appearing on multiple PDF pages (End-to-end PDF build)
// ---------------------------------------------------------------------------
test('18. Same employee appearing on multiple PDF pages is matched and highlighted on all pages', async () => {
  const emp = makeEmployee({
    _id: 'emp-pages',
    name: 'Harak Lal Keer',
    locationId: 'loc-law',
    locationName: 'Law Garden',
    bankAccountNumber: '492702010055667',
    bankRoutingCode: 'UBIN0549274',
  });
  const index = buildBankEmployeeIndex([emp]);

  const pdfBuffer = await createTestBankPdf([
    [
      { x: 30, y: 740, text: '01/11/2026' },
      { x: 100, y: 740, text: 'NEFT_OUT:REF1/HARAK LAL KEER/UBIN0549274/492702010055667' },
      { x: 450, y: 740, text: '11,000.00' },
    ],
    [
      { x: 30, y: 740, text: '16/11/2026' },
      { x: 100, y: 740, text: 'NEFT_OUT:REF2/HARAK LAL KEER/UBIN0549274/492702010055667' },
      { x: 450, y: 740, text: '2,500.00' },
    ],
  ]);

  const pages = await extractPageTexts(pdfBuffer);
  const sourceDoc = await loadSourcePdf(pdfBuffer);
  const page0Res = matchBankStatementPage(pages[0], index, { pageIndex: 0, pageWidth: 595, pageHeight: 842 });
  const page1Res = matchBankStatementPage(pages[1], index, { pageIndex: 1, pageWidth: 595, pageHeight: 842 });

  assert.equal(page0Res.exactMatches.length, 1);
  assert.equal(page1Res.exactMatches.length, 1);

  const built = await buildLocationPdf(
    [sourceDoc],
    [pages],
    [pdfBuffer],
    [
      { sourceIndex: 0, pageIndex: 0, employees: [emp], highlightRects: page0Res.highlightRects },
      { sourceIndex: 0, pageIndex: 1, employees: [emp], highlightRects: page1Res.highlightRects },
    ],
    { docType: 'bank_statement', bankIndex: index },
  );

  assert.ok(built && built.buffer.length > 0);
  assert.equal(built.pageCount, 2);
  assert.deepEqual(built.pageNumbers, [1, 2]);
});

// ---------------------------------------------------------------------------
// 19. Employee database integrity: no employee created or mutated; inactive respected
// ---------------------------------------------------------------------------
test('19. Matching never creates or mutates employee records and respects inactive employees', () => {
  const activeEmp = Object.freeze(makeEmployee({
    _id: 'emp-active',
    name: 'Active User',
    bankAccountNumber: '123456789012',
    bankRoutingCode: 'SBIN0001234',
    status: 'active',
  }));
  const disabledEmp = Object.freeze(makeEmployee({
    _id: 'emp-disabled',
    name: 'Disabled User',
    bankAccountNumber: '999999999999',
    bankRoutingCode: 'SBIN0001234',
    status: 'disabled',
  }));
  const employees = Object.freeze([activeEmp, disabledEmp]);
  const snapshotBefore = JSON.stringify(employees);

  const index = buildBankEmployeeIndex(employees);

  // Disabled employee must not match
  const disabledRes = matchBankTransaction({
    beneficiary: 'Disabled User',
    accountNumber: '999999999999',
    ifsc: 'SBIN0001234',
  }, index);
  assert.equal(disabledRes.status, MATCH_STATUS.UNMATCHED);
  assert.equal(disabledRes.matchedEmployeeId, null);

  // Unknown employee must not create any new employee
  const unknownRes = matchBankTransaction({
    beneficiary: 'Brand New Person',
    accountNumber: '777777777777',
    ifsc: 'HDFC0001234',
  }, index);
  assert.equal(unknownRes.status, MATCH_STATUS.UNMATCHED);
  assert.equal(employees.length, 2);
  assert.equal(JSON.stringify(employees), snapshotBefore);
});

// ---------------------------------------------------------------------------
// 21. Transaction amount is taken after the date-dash, never the running balance
// ---------------------------------------------------------------------------
test('21. Amount is the transaction amount, not the running balance printed on the row', () => {
  const { parseBankTransactionText } = require('../src/services/bankStatementMatchingService');
  const parsed = parseBankTransactionText(
    'NEFT_OUT:PUNBQ26286298684/PRITHAVIPAL 31,83,234.70 T43571983 13-10-2026 - 21,275.00 SINGH /SBIN0014133/35354687670 Cr.',
  );
  assert.equal(parsed.amount, 21275);
  assert.equal(parsed.accountNumber, '35354687670');
  assert.equal(parsed.ifsc, 'SBIN0014133');
  assert.equal(parsed.transactionDate, '13-10-2026');

  const parsed2 = parseBankTransactionText(
    'NEFT_OUT:PUNBO26282212483/JAGDEESH 6,49,076.13 T26313893 09-10-2026 - 875.00 SINGH /SBIN0007929/40932160966 Cr.',
  );
  assert.equal(parsed2.amount, 875);
});

test('20. Cloned Bank Statement PDF builds custom PNB cover + DB transaction rows', async () => {
  const built = await buildClonedBankStatementPdfBuffer({
    organizationName: 'Shreeji Caretaker Company',
    locationName: 'Law Garden',
    locationOpNumber: 'OP-101',
    month: '2026-11',
    statementHeader: {
      accountNumber: '409100C100000077',
      branchName: 'RAJSAMAND (KAKROLI)RAJSAMAND',
      bankAddress: 'JK MOD STATION ROAD',
      branchPin: '313324',
      branchIfsc: 'PUNB0409100',
      accountName: 'SHREEJI CARETAKER COMPANY PROP PRAHLAD SINGH SOLANKI',
      customerAddress: 'GOVIND NAGAR HOUSING BOARD RAJSAMAND',
      customerPin: '313324',
      nominee: 'HEERA KUNWAR',
      statementPeriod: '01-10-2026 to 15-10-2026',
    },
    transactions: [
      {
        txnNo: 'T43571983',
        transactionDate: '13-10-2026',
        cleanDescription: 'NEFT_OUT:PUNBQ26286298684/PRITHAVIPAL SINGH /SBIN0014133/35354687670',
        chequeNo: '-',
        amount: 21275,
        balance: '31,83,234.70 Cr.',
      },
      {
        txnNo: 'T43571551',
        transactionDate: '13-10-2026',
        cleanDescription: 'NEFT_OUT:PUNBQ26286298679/SANTOSH KUMAR /SBIN0011411/38326582589',
        chequeNo: '-',
        amount: 21275,
        balance: '32,04,509.70 Cr.',
      },
    ],
  });

  assert.ok(Buffer.isBuffer(built.buffer) && built.buffer.length > 500);
  assert.equal(built.pageCount, 1);
  assert.equal(built.totalAmount, 42550);

  const extracted = await extractPageTexts(built.buffer);
  assert.equal(extracted.length, 1);
  assert.ok(extracted[0].text.includes('Account Statement for Account Number 409100C100000077'));
  assert.ok(extracted[0].text.includes('Branch Details'));
  assert.ok(extracted[0].text.includes('RAJSAMAND'));
  assert.ok(extracted[0].text.includes('PUNB0409100'));
  assert.ok(extracted[0].text.includes('HEERA KUNWAR'));
  assert.ok(extracted[0].text.includes('T43571983'));
  assert.ok(extracted[0].text.includes('21,275.00'));
  assert.ok(extracted[0].text.includes('31,83,234.70 Cr.'));
  assert.ok(extracted[0].text.includes('Page No 1'));
});

test('22. Extracts all PNB multi-line, hyphenated, masked, and prefix patterns cleanly', () => {
  const cases = [
    {
      raw: 'NEFT_OUT:PUNBL26280523104/MANGI LAL GADRI/BARB0BHINDE/4490810002328',
      beneficiary: 'MANGI LAL GADRI',
      ifsc: 'BARB0BHINDE',
      acc: '4490810002328',
      ref: 'PUNBL26280523104',
    },
    {
      raw: 'NEFT_OUT:PUNBQ26286298853/YOVRAJ\nRAMCHANDRA\n/BKID0009610/9610101100057',
      beneficiary: 'YOVRAJ RAMCHANDRA',
      ifsc: 'BKID0009610',
      acc: '9610101100057',
      ref: 'PUNBQ26286298853',
    },
    {
      raw: 'NEFT_OUT:PUNBL26279044221/DINESH\nTAMBTKER /HDFC0001769/5010002997203',
      beneficiary: 'DINESH TAMBTKER',
      ifsc: 'HDFC0001769',
      acc: '5010002997203',
      ref: 'PUNBL26279044221',
    },
    {
      raw: 'NEFT_OUT:PUNBQ26286298838/AKASH\nGURUNATH /BARB0VJPADG/7203010000863',
      beneficiary: 'AKASH GURUNATH',
      ifsc: 'BARB0VJPADG',
      acc: '7203010000863',
      ref: 'PUNBQ26286298838',
    },
    {
      raw: 'NEFT_OUT:PUNBQ26286298710/DHAN BAHADUR\n/HDFC0002100/5010045887434',
      beneficiary: 'DHAN BAHADUR',
      ifsc: 'HDFC0002100',
      acc: '5010045887434',
      ref: 'PUNBQ26286298710',
    },
    {
      raw: 'NEFT_OUT:PUNBQ26286298847/AVINASH\nSUBHASH /SBIN0016326/34014097867',
      beneficiary: 'AVINASH SUBHASH',
      ifsc: 'SBIN0016326',
      acc: '34014097867',
      ref: 'PUNBQ26286298847',
    },
    {
      raw: 'NEFT_OUT:PUNBS26280523104/MUNU MUNA-II/SBIN0001234/123456789012',
      beneficiary: 'MUNU MUNA-II',
      ifsc: 'SBIN0001234',
      acc: '123456789012',
      ref: 'PUNBS26280523104',
    },
    {
      raw: 'NEFT_OUT:PUNBO26280523104/RAVI KUMAR/SBIN0001234/123456789012',
      beneficiary: 'RAVI KUMAR',
      ifsc: 'SBIN0001234',
      acc: '123456789012',
      ref: 'PUNBO26280523104',
    },
    {
      raw: 'NEFT_OUT:PUNBK26280523104/SURESH/SBIN0001234/123456789012',
      beneficiary: 'SURESH',
      ifsc: 'SBIN0001234',
      acc: '123456789012',
      ref: 'PUNBK26280523104',
    },
  ];

  for (const c of cases) {
    const parsed = parseBankTransactionText(c.raw);
    assert.equal(parsed.beneficiary, c.beneficiary);
    assert.equal(parsed.ifsc, c.ifsc);
    assert.equal(parsed.accountNumber, c.acc);
    assert.equal(parsed.transactionReference, c.ref);
    assert.equal(parsed.transactionType, 'NEFT_OUT');
    assert.ok(parsed.extractionConfidence >= 0.8);
  }
});

test('23. Extracts masked account last4 and complete beneficiary name from To:XXXX####:NAME', () => {
  const maskedCases = [
    ['To:XXXX0827:JITENDRAPAL SINGH', '0827', 'JITENDRAPAL SINGH'],
    ['To:XXXX5236:DEVENDER KUMAR', '5236', 'DEVENDER KUMAR'],
    ['To:XXXX3962:PURNA BAHADUR SANYASI', '3962', 'PURNA BAHADUR SANYASI'],
    ['To:XXXX9677:ABDUL KAYUM', '9677', 'ABDUL KAYUM'],
  ];

  for (const [raw, last4, expectedName] of maskedCases) {
    const parsed = parseBankTransactionText(raw);
    assert.equal(parsed.maskedAccountLast4, last4);
    assert.equal(parsed.beneficiary, expectedName);
    assert.equal(parsed.accountNumber, '');
    assert.equal(parsed.transactionType, 'MASKED_TRANSFER');
  }
});

test('24. Excludes non-employee company credits, returns, sweeps, NRTGS, and statutory entities', () => {
  const nonEmployeeRows = [
    'NEFT_IN:PUNBL26280523104/POWER GRID CORPORATION/SBIN0001234/123456789012',
    'BY TRANSFER NHPC LIMITED PAYMENT',
    'EPF CONTRIBUTION CHALLAN PAYMENT',
    'NEFT_IN:PUNBQ12345678/SHREEJI CARETAKER COM/PUNB0409100/409100123456',
    'NRTGS:PUNBR26280523104/COMPANY TRANSFER',
    'SWEEP TRANSFER TO FD ACCOUNT',
    'REPAYMENT CREDIT REF 998877',
    'RETURN NEFT_OUT:PUNBL26280523104/INVALID ACCOUNT',
  ];

  const index = buildBankEmployeeIndex([]);
  for (const raw of nonEmployeeRows) {
    const res = matchBankTransaction({ rawText: raw }, index);
    assert.equal(res.status, MATCH_STATUS.NON_EMPLOYEE_TRANSACTION, `Expected NON_EMPLOYEE_TRANSACTION for: ${raw}`);
  }
});
