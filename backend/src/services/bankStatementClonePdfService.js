const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const BankStatementTransaction = require('../models/BankStatementTransaction');
const StatutorySourceUpload = require('../models/StatutorySourceUpload');
const Location = require('../models/Location');
const Employee = require('../models/Employee');
const { httpError } = require('../utils/httpError');
const {
  getSignedStatutoryDownloadUrl,
} = require('./cloudinaryService');
const {
  parseBankStatementHeader,
  normalizePnbBranchFields,
  parseBankTransactionText,
  normalizeName,
  normalizeAccountNumber,
} = require('./bankStatementMatchingService');

function notExpiredFilter(now = new Date()) {
  return {
    $or: [
      { expiresAt: { $gt: now } },
      { expiresAt: null },
      { expiresAt: { $exists: false } },
    ],
  };
}

/**
 * Older uploads leave unique employee-name hits as REVIEW_REQUIRED (account in statement
 * differs from master) with no locationId — so Get All Documents / clone PDF skip them.
 * Promote unique full-account or unique-name matches for this location to EXACT_MATCH.
 */
async function promoteUniqueMatchesForLocation({ month, locationId, organizationId } = {}) {
  if (!month || !locationId) return 0;

  const employeeFilter = { locationId, status: 'active' };
  if (organizationId) employeeFilter.organizationId = organizationId;

  const [employees, location] = await Promise.all([
    Employee.find(employeeFilter)
      .select('_id name organizationId locationId bankAccountNumber bankAccountHolder')
      .lean(),
    Location.findById(locationId).select('_id name workName organizationId').lean(),
  ]);
  if (!employees.length) return 0;

  const locationLabel = String(location?.name || location?.workName || '').slice(0, 200);
  const byAccount = new Map();
  const byName = new Map();

  for (const employee of employees) {
    const account = normalizeAccountNumber(employee.bankAccountNumber);
    if (account.length >= 9) {
      if (!byAccount.has(account)) byAccount.set(account, []);
      byAccount.get(account).push(employee);
    }
    const nameKey = normalizeName(employee.name) || normalizeName(employee.bankAccountHolder);
    if (nameKey) {
      if (!byName.has(nameKey)) byName.set(nameKey, []);
      byName.get(nameKey).push(employee);
    }
  }

  const reviewRows = await BankStatementTransaction.find({
    month,
    status: { $in: ['REVIEW_REQUIRED', 'UNMATCHED'] },
    ...notExpiredFilter(),
  })
    .select('_id accountNumber beneficiaryName matchedEmployeeName particulars status')
    .lean();
  if (!reviewRows.length) return 0;

  const ops = [];
  const seen = new Set();

  for (const row of reviewRows) {
    const rowId = String(row._id);
    if (seen.has(rowId)) continue;

    const account = normalizeAccountNumber(row.accountNumber);
    let employee = null;
    let method = '';

    if (account.length >= 9) {
      const accountHits = byAccount.get(account) || [];
      if (accountHits.length === 1) {
        employee = accountHits[0];
        method = 'EXACT_ACCOUNT_PROMOTE';
      }
    }

    if (!employee) {
      const nameKey = normalizeName(row.beneficiaryName) || normalizeName(row.matchedEmployeeName);
      if (nameKey) {
        const nameHits = byName.get(nameKey) || [];
        if (nameHits.length === 1) {
          employee = nameHits[0];
          method = 'UNIQUE_NAME_PROMOTE';
        }
      }
    }

    if (!employee) continue;
    seen.add(rowId);
    ops.push({
      updateOne: {
        filter: { _id: row._id },
        update: {
          $set: {
            status: 'EXACT_MATCH',
            matchingLevel: method === 'EXACT_ACCOUNT_PROMOTE' ? 2 : 3,
            matchingMethod: method,
            confidenceScore: method === 'EXACT_ACCOUNT_PROMOTE' ? 95 : 80,
            matchingReasons: [
              method === 'EXACT_ACCOUNT_PROMOTE'
                ? 'Promoted unique full account match for Get All Documents'
                : 'Promoted unique employee name match for Get All Documents',
            ],
            reviewStatus: 'CONFIRMED',
            matchedEmployeeId: employee._id,
            matchedEmployeeName: String(employee.name || '').slice(0, 120),
            organizationId: employee.organizationId || organizationId || location?.organizationId || null,
            locationId: employee.locationId || locationId,
            locationName: locationLabel,
          },
        },
      },
    });
  }

  if (!ops.length) return 0;
  const result = await BankStatementTransaction.bulkWrite(ops, { ordered: false });
  return result.modifiedCount || result.nModified || ops.length;
}

const PNB_HEADER_PATH = path.join(__dirname, '../assets/pnb-statement-header.png');
let cachedPnbHeaderBytes = null;

const PAGE_W = 841.89; // A4 Landscape
const PAGE_H = 595.28;
const MARGIN_X = 32;
const MARGIN_TOP = 32;
const MARGIN_BOTTOM = 34;
const CONTENT_W = PAGE_W - MARGIN_X * 2; // 777.89 pt

function formatInr(amount) {
  const num = Number(amount) || 0;
  return num.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** Sanitize text to WinAnsi-safe ASCII for StandardFonts.Helvetica. */
function safePdfText(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function wrapText(text, font, fontSize, maxWidth) {
  const clean = safePdfText(text);
  if (!clean) return [''];
  const words = clean.split(' ');
  const lines = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
      let chunk = '';
      for (const ch of word) {
        if (font.widthOfTextAtSize(chunk + ch, fontSize) > maxWidth) {
          if (chunk) lines.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      current = chunk;
    } else {
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [''];
}

/**
 * Format NEFT description into 2 clean lines like the original statement:
 *   Line 1: NEFT_OUT:REF/BENEFICIARY NAME
 *   Line 2: /IFSC/ACCOUNT_NO
 */
function formatDescriptionLines(description, font, fontSize, maxWidth) {
  const clean = safePdfText(description).replace(/\s+\.$/, '').trim();
  const ifscSplit = /^(.*?)(\/[A-Z]{4}0[A-Z0-9]{6}\/\d{9,20}.*)$/i.exec(clean);
  if (ifscSplit) {
    const line1 = wrapText(ifscSplit[1].trim(), font, fontSize, maxWidth);
    const line2 = wrapText(ifscSplit[2].trim(), font, fontSize, maxWidth);
    return [...line1, ...line2];
  }
  return wrapText(clean, font, fontSize, maxWidth);
}

// Exact 8-column proportions matching the original Account Statement table (total = 777.89 pt)
const COLUMNS = [
  { key: 'txnNo', width: 70, align: 'center' },
  { key: 'txnDate', width: 70, align: 'center' },
  { key: 'description', width: 230, align: 'center' },
  { key: 'chequeNo', width: 145, align: 'center' },
  { key: 'drAmount', width: 72, align: 'right' },
  { key: 'crAmount', width: 64, align: 'right' },
  { key: 'balance', width: 68, align: 'right' },
  { key: 'remarks', width: 58.89, align: 'center' },
];

function loadPnbHeaderBytes() {
  if (cachedPnbHeaderBytes?.length) return cachedPnbHeaderBytes;
  cachedPnbHeaderBytes = fs.readFileSync(PNB_HEADER_PATH);
  return cachedPnbHeaderBytes;
}

/**
 * Draw PNB banner + branch/customer block on the current page (same page as the
 * transaction table, matching the online statement template).
 * Returns the Y cursor just below the header content.
 */
async function drawStatementHeaderBlock(page, statementHeader, fontRegular, fontBold, logoImage) {
  const header = normalizePnbBranchFields(statementHeader || {});
  const black = rgb(0, 0, 0);
  const bannerMarginX = 18;
  let cursorY = PAGE_H - 8;

  if (logoImage) {
    const bannerW = PAGE_W - bannerMarginX * 2;
    // Keep near-native aspect so the high-res PNB strip stays sharp (no vertical squash).
    const bannerH = Math.min(52, (logoImage.height / logoImage.width) * bannerW);
    page.drawImage(logoImage, {
      x: bannerMarginX,
      y: cursorY - bannerH,
      width: bannerW,
      height: bannerH,
    });
    cursorY -= bannerH + 12;
  } else {
    cursorY -= 8;
  }

  const accountNo = safePdfText(header.accountNumber || '');
  const titleText = accountNo
    ? `Account Statement for Account Number ${accountNo}`
    : 'Account Statement';
  const titleSize = 10.5;
  const titleW = fontRegular.widthOfTextAtSize(titleText, titleSize);
  page.drawText(titleText, {
    x: (PAGE_W - titleW) / 2,
    y: cursorY,
    size: titleSize,
    font: fontRegular,
    color: black,
  });
  cursorY -= 18;

  const labelX = 40;
  const valueX = 150;
  const sectionGap = 8;
  const lineGap = 11;
  const labelSize = 9;
  const valueSize = 9;

  const drawSectionTitle = (title) => {
    page.drawText(safePdfText(title), {
      x: labelX,
      y: cursorY,
      size: 9.5,
      font: fontBold,
      color: black,
    });
    cursorY -= lineGap;
  };

  const drawField = (label, value) => {
    page.drawText(safePdfText(label), {
      x: labelX,
      y: cursorY,
      size: labelSize,
      font: fontBold,
      color: black,
    });
    const lines = wrapText(value || '', fontRegular, valueSize, PAGE_W - valueX - 40);
    for (let i = 0; i < lines.length; i += 1) {
      page.drawText(lines[i], {
        x: valueX,
        y: cursorY - i * lineGap,
        size: valueSize,
        font: fontRegular,
        color: black,
      });
    }
    cursorY -= Math.max(1, lines.length) * lineGap;
  };

  drawSectionTitle('Branch Details');
  drawField('Branch Name:', header.branchName);
  drawField('Bank Address:', header.bankAddress);
  drawField('City:', header.branchCity);
  drawField('Pin:', header.branchPin);
  drawField('IFSC Code:', header.branchIfsc);
  cursorY -= sectionGap;

  drawSectionTitle('Customer Details');
  drawField('Account Name:', header.accountName);
  drawField('Customer Address:', header.customerAddress);
  drawField('City:', header.customerCity);
  drawField('Pin:', header.customerPin);
  cursorY -= sectionGap;

  drawField('Nominee :', header.nominee);
  drawField('Statement Period :', header.statementPeriod);

  return cursorY - 10;
}

/**
 * Generate a cloned Bank Statement PDF: PNB header + transaction table on the
 * same first page (like the online statement), with overflow on later pages.
 */
async function buildClonedBankStatementPdfBuffer({
  statementHeader = null,
  transactions = [],
  sourcePdfBuffer = null, // kept for callers; cover no longer copies original PDF page 1
}) {
  void sourcePdfBuffer;
  const doc = await PDFDocument.create();
  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);

  let logoImage = null;
  try {
    logoImage = await doc.embedPng(loadPnbHeaderBytes());
  } catch (error) {
    console.warn('Could not embed PNB header banner:', error.message || error);
  }

  const black = rgb(0, 0, 0);
  const gridColor = rgb(0.15, 0.15, 0.15);

  const header = normalizePnbBranchFields(statementHeader || {});
  const accountNo = safePdfText(header.accountNumber || '');
  const titleText = accountNo
    ? `Account Statement for Account Number ${accountNo}`
    : 'Account Statement';

  const fontSize = 7.8;
  const lineHeight = 10;
  const cellPadX = 4;
  const cellPadY = 4;

  let page = null;
  let cursorY = 0;
  let isFirstPage = true;

  const drawVerticalGridLines = (topY, bottomY) => {
    let x = MARGIN_X;
    for (let i = 0; i <= COLUMNS.length; i += 1) {
      page.drawLine({
        start: { x, y: topY },
        end: { x, y: bottomY },
        thickness: 0.55,
        color: gridColor,
      });
      if (i < COLUMNS.length) x += COLUMNS[i].width;
    }
  };

  const startTableTopBorder = () => {
    page.drawLine({
      start: { x: MARGIN_X, y: cursorY },
      end: { x: PAGE_W - MARGIN_X, y: cursorY },
      thickness: 0.55,
      color: gridColor,
    });
  };

  const addNewPage = async () => {
    page = doc.addPage([PAGE_W, PAGE_H]);

    if (isFirstPage) {
      cursorY = await drawStatementHeaderBlock(
        page,
        header,
        fontRegular,
        fontBold,
        logoImage,
      );
      isFirstPage = false;
    } else {
      cursorY = PAGE_H - MARGIN_TOP;
      const titleW = fontRegular.widthOfTextAtSize(titleText, 10.5);
      page.drawText(titleText, {
        x: Math.max(MARGIN_X, (PAGE_W - titleW) / 2 - 40),
        y: cursorY - 10,
        size: 10.5,
        font: fontRegular,
        color: black,
      });
      cursorY -= 22;
    }

    startTableTopBorder();
  };

  await addNewPage();

  let totalAmount = 0;

  for (let i = 0; i < transactions.length; i += 1) {
    const tx = transactions[i];
    const parsedFallback = (!tx.txnNo || !tx.cleanDescription || !tx.balance)
      ? parseBankTransactionText(tx.particulars || '')
      : {};

    const txnNo = tx.txnNo || parsedFallback.txnNo || '';
    const txnDate = tx.transactionDate || parsedFallback.transactionDate || '';
    const description = tx.cleanDescription || parsedFallback.cleanDescription || tx.particulars || '';
    const chequeNo = tx.chequeNo || '-';
    const amount = Number(tx.amount) || 0;
    const balance = tx.balance || parsedFallback.balance || '';
    totalAmount += amount;

    const values = {
      txnNo: wrapText(txnNo, fontRegular, fontSize, COLUMNS[0].width - cellPadX * 2),
      txnDate: wrapText(txnDate, fontRegular, fontSize, COLUMNS[1].width - cellPadX * 2),
      description: formatDescriptionLines(description, fontRegular, fontSize, COLUMNS[2].width - cellPadX * 2),
      chequeNo: [safePdfText(chequeNo || '-')],
      drAmount: [amount > 0 ? formatInr(amount) : ''],
      crAmount: [''],
      balance: wrapText(balance, fontRegular, fontSize, COLUMNS[6].width - cellPadX * 2),
      remarks: [''],
    };

    const maxLines = Math.max(...Object.values(values).map((arr) => arr.length), 1);
    const rowH = Math.max(maxLines * lineHeight + cellPadY * 2, 22);

    if (cursorY - rowH < MARGIN_BOTTOM) {
      await addNewPage();
    }

    const topY = cursorY;
    const bottomY = cursorY - rowH;

    // Bottom border + vertical cell grid lines (pure white background)
    page.drawLine({
      start: { x: MARGIN_X, y: bottomY },
      end: { x: PAGE_W - MARGIN_X, y: bottomY },
      thickness: 0.55,
      color: gridColor,
    });
    drawVerticalGridLines(topY, bottomY);

    let x = MARGIN_X;
    for (const col of COLUMNS) {
      const lines = values[col.key];
      const totalTextH = lines.length * lineHeight;
      const startY = topY - (rowH - totalTextH) / 2 - fontSize + 1;

      for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
        const lineText = lines[lineIdx];
        if (!lineText) continue;
        const textW = fontRegular.widthOfTextAtSize(lineText, fontSize);
        let drawX = x + cellPadX;
        if (col.align === 'right') drawX = x + col.width - cellPadX - textW;
        else if (col.align === 'center') drawX = x + (col.width - textW) / 2;
        const drawY = startY - lineIdx * lineHeight;
        page.drawText(lineText, {
          x: Math.max(x + 2, drawX),
          y: drawY,
          size: fontSize,
          font: fontRegular,
          color: black,
        });
      }
      x += col.width;
    }

    cursorY = bottomY;
  }

  // Footer on every page
  const totalPages = doc.getPageCount();
  for (let p = 0; p < totalPages; p += 1) {
    const pg = doc.getPage(p);
    const pageLabel = `Page No ${p + 1}`;
    pg.drawText(pageLabel, {
      x: PAGE_W - MARGIN_X - 185,
      y: 14,
      size: 7.5,
      font: fontRegular,
      color: black,
    });
  }

  const buffer = Buffer.from(await doc.save({ useObjectStreams: false }));
  return { buffer, pageCount: totalPages, totalAmount };
}

function bufferFromStoredFile(file) {
  if (!file) return null;
  if (Buffer.isBuffer(file)) return file.length ? file : null;
  if (file.buffer) {
    const buf = Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.from(file.buffer);
    return buf.length ? buf : null;
  }
  try {
    const buf = Buffer.from(file);
    return buf.length ? buf : null;
  } catch {
    return null;
  }
}

function fetchUrlBuffer(url) {
  return new Promise((resolve, reject) => {
    const client = String(url).startsWith('http://') ? http : https;
    const request = client.get(url, (response) => {
      if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume();
        fetchUrlBuffer(response.headers.location).then(resolve).catch(reject);
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`HTTP ${response.statusCode}`));
        return;
      }
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve(Buffer.concat(chunks)));
    });
    request.on('error', reject);
  });
}

async function loadSourcePdfBuffer(source) {
  const fromMongo = bufferFromStoredFile(source?.file);
  if (fromMongo) return fromMongo;

  if (source?.cloudinaryPublicId) {
    const signedUrl = getSignedStatutoryDownloadUrl(
      source.cloudinaryPublicId,
      source.cloudinaryResourceType || 'raw',
    );
    if (signedUrl) {
      try {
        const buf = await fetchUrlBuffer(signedUrl);
        if (buf?.length) return buf;
      } catch (error) {
        console.warn('Signed Cloudinary fetch for bank source failed:', error.message || error);
      }
    }
  }

  if (source?.cloudinaryUrl) {
    try {
      const buf = await fetchUrlBuffer(source.cloudinaryUrl);
      if (buf?.length) return buf;
    } catch (error) {
      console.warn('Cloudinary URL fetch for bank source failed:', error.message || error);
    }
  }

  return null;
}

const SOURCE_SELECT = '+file statementHeader cloudinaryPublicId cloudinaryUrl cloudinaryResourceType fileName month';

/** Parse DD-MM-YYYY / DD/MM/YYYY → { year, month } or null. */
function parseIndianDateParts(value) {
  const match = /^(\d{2})[\/-](\d{2})[\/-](\d{4})$/.exec(String(value || '').trim());
  if (!match) return null;
  return { day: Number(match[1]), month: Number(match[2]), year: Number(match[3]) };
}

/** Prefer a source whose Statement Period mentions the selected payroll month. */
function statementPeriodOverlapsMonth(period, month) {
  if (!period || !month || !/^\d{4}-\d{2}$/.test(month)) return false;
  const wantYear = Number(month.slice(0, 4));
  const wantMonth = Number(month.slice(5, 7));
  const text = String(period);
  for (const token of text.match(/\d{2}[\/-]\d{2}[\/-]\d{4}/g) || []) {
    const parts = parseIndianDateParts(token);
    if (parts && parts.year === wantYear && parts.month === wantMonth) return true;
  }
  const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const name = monthNames[wantMonth - 1];
  if (name && new RegExp(`${name}[a-z]*[\\s\\-/]*${wantYear}`, 'i').test(text)) return true;
  if (text.includes(`${String(wantMonth).padStart(2, '0')}-${wantYear}`) || text.includes(`${wantYear}-${String(wantMonth).padStart(2, '0')}`)) {
    return true;
  }
  return false;
}

/**
 * Only use bank statement uploads for the requested month.
 * Never fall back to another month's PDF (same filename elsewhere used to mix headers/periods).
 */
async function findBankStatementSource(month) {
  if (!month || !/^\d{4}-\d{2}$/.test(String(month))) return null;

  const forMonth = await StatutorySourceUpload.find({
    month,
    docType: 'bank_statement',
    ...notExpiredFilter(),
  })
    .sort({ createdAt: -1 })
    .select(SOURCE_SELECT)
    .lean();
  if (!forMonth.length) return null;

  const overlapping = forMonth.find((source) => (
    statementPeriodOverlapsMonth(source.statementHeader?.statementPeriod, month)
  ));
  return overlapping || forMonth[0];
}

/**
 * Load statementHeader + raw PDF buffer from the uploaded bank_statement source for this month.
 * If an older upload didn't have statementHeader cached yet, parse Page 1 once and cache it.
 */
async function resolveSourceForMonth(month) {
  const source = await findBankStatementSource(month);
  if (!source) return { statementHeader: null, sourcePdfBuffer: null };

  const sourcePdfBuffer = await loadSourcePdfBuffer(source);

  if (source.statementHeader && Object.values(source.statementHeader).some(Boolean)) {
    return { statementHeader: source.statementHeader, sourcePdfBuffer };
  }
  if (!sourcePdfBuffer) return { statementHeader: null, sourcePdfBuffer: null };

  try {
    const { extractPageTexts } = require('./statutoryDocumentService');
    const pages = await extractPageTexts(sourcePdfBuffer);
    const parsed = parseBankStatementHeader(pages[0]?.text || '');
    if (Object.values(parsed).some(Boolean)) {
      await StatutorySourceUpload.updateOne(
        { _id: source._id },
        { $set: { statementHeader: parsed } },
      ).catch(() => null);
      return { statementHeader: parsed, sourcePdfBuffer };
    }
  } catch (error) {
    console.warn('Could not extract bank statement header from source PDF:', error.message || error);
  }
  return { statementHeader: null, sourcePdfBuffer };
}

/**
 * Load saved EXACT_MATCH bank transactions for a location & month from MongoDB
 * and build the cloned Bank Statement PDF (Original Page 1 + matched statement pages).
 */
async function generateLocationBankStatementClonePdf({ organizationId, locationId, month }) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) {
    throw httpError(400, 'Choose a valid month (YYYY-MM).');
  }

  // Promote unique name/account REVIEW rows so Get All Documents can include this location.
  try {
    await promoteUniqueMatchesForLocation({ month, locationId, organizationId });
  } catch (error) {
    console.warn('Bank statement unique-match promote skipped:', error.message || error);
  }

  // Scope by payroll `month` + location only. Do not also require organizationId —
  // some older rows have null org, and locationId already pins the site.
  // Do not filter by transactionDate calendar month: a Nov payroll upload can
  // legitimately contain late-Oct / early-Nov payment dates.
  const now = new Date();
  const [location, transactions, sourceInfo] = await Promise.all([
    Location.findById(locationId).select('_id name workName opNumber organizationId').lean(),
    BankStatementTransaction.find({
      month,
      locationId,
      status: 'EXACT_MATCH',
      // Same 5-month retention as Statutory PDFs / Bank Data purge.
      $or: [
        { expiresAt: { $gt: now } },
        { expiresAt: null },
        { expiresAt: { $exists: false } },
      ],
    })
      .sort({ pageNumber: 1, rowIndex: 1, createdAt: 1 })
      .lean(),
    resolveSourceForMonth(month),
  ]);

  if (!transactions.length) {
    throw httpError(
      404,
      'No confirmed bank statement entries found in database for this location and month. Upload the bank statement PDF on Statutory PDFs first.',
    );
  }

  const locationLabel = location?.name || location?.workName || 'location';
  void organizationId;

  const built = await buildClonedBankStatementPdfBuffer({
    statementHeader: sourceInfo.statementHeader,
    sourcePdfBuffer: sourceInfo.sourcePdfBuffer,
    transactions,
  });

  const safeSlug = String(locationLabel).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 40) || 'location';
  return {
    file: built.buffer,
    fileName: `bank-statement-clone-${month}-${safeSlug}.pdf`,
    mimeType: 'application/pdf',
    transactionCount: transactions.length,
    totalAmount: built.totalAmount,
    pageCount: built.pageCount,
  };
}

module.exports = {
  buildClonedBankStatementPdfBuffer,
  generateLocationBankStatementClonePdf,
  promoteUniqueMatchesForLocation,
  resolveSourceForMonth,
};
