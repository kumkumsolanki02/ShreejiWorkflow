const https = require('https');
const http = require('http');
const mongoose = require('mongoose');
const { PDFDocument, BlendMode, degrees, rgb } = require('pdf-lib');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const Employee = require('../models/Employee');
const Location = require('../models/Location');
const LocationStatutoryDocument = require('../models/LocationStatutoryDocument');
const StatutorySourceUpload = require('../models/StatutorySourceUpload');
const BankStatementTransaction = require('../models/BankStatementTransaction');
const {
  deleteStatutoryPdf,
  getSignedStatutoryDownloadUrl,
  isCloudinaryConfigured,
  STATUTORY_FOLDER,
  uploadStatutoryFile,
} = require('./cloudinaryService');
const {
  MATCH_STATUS,
  buildBankEmployeeIndex,
  matchBankTransaction,
  matchBankStatementPage,
  highlightRectsForBankStatementPage,
  parseBankStatementHeader,
} = require('./bankStatementMatchingService');
const { httpError } = require('../utils/httpError');
const { loadMupdf, openPdfDocument, renderPdfPageImage } = require('../utils/pdfPageRender');
const { contentTypeForUpload, isPdfUpload } = require('../utils/statutoryUploadTypes');

const DOC_TYPES = LocationStatutoryDocument.DOC_TYPES;
/** Uploaded once per month. Receipts, challans, and extras attach to every location pack. */
const GLOBAL_DOC_TYPES = [
	'payment_confirmation_receipt',
	'pf_provisional_challan',
	'esic_transaction_details',
	'esic_transaction_details_2',
	'extra_documents',
];
/** Either slot may hold either employer. Get all documents attaches only the ESIC employer-code match. */
const ESIC_TRANSACTION_DOC_TYPES = [
	'esic_transaction_details',
	'esic_transaction_details_2',
];
const esicEmployerTextCache = new Map();
/**
 * These types may have many source PDFs in one month.
 * Always rematch every stored source for THAT month together and rebuild —
 * never append only the newest file, and never mix another month's uploads.
 */
const REMATCH_ALL_SOURCE_TYPES = new Set(['esic', 'epf_ecr']);
const RETENTION_MONTHS = LocationStatutoryDocument.RETENTION_MONTHS;
const DOC_TYPE_LABEL = 'bank_statement, epf_ecr, esic, payment_confirmation_receipt, pf_provisional_challan, esic_transaction_details, esic_transaction_details_2, extra_documents, or e_invoice';
const HIGHLIGHT_YELLOW = rgb(1, 0.92, 0.2);
const MIN_PAGE_TEXT_CHARS = 20;
/** Standard A4 landscape (PDF points) — bank statements print correctly at this size. */
const A4_LANDSCAPE = { width: 841.89, height: 595.28 };
const BANK_PRINT_MARGIN = 14;

/** Fast native 90° CW canvas rotation with smoothing disabled for sharp text. */
function rotateCanvas90CwPixelPerfect(sourceCanvas) {
  const width = sourceCanvas.width;
  const height = sourceCanvas.height;
  const rotated = createCanvas(height, width);
  const ctx = rotated.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.translate(height, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(sourceCanvas, 0, 0);
  return rotated;
}

/**
 * Embed a bank raster page onto A4 landscape, rotated 90° CW and scaled to fit margins.
 * Uses lossless PNG so text/highlights stay as sharp as vector pages on screen and print.
 */
async function addBankImagePageForPrint(output, rendered) {
  let sourceCanvas = rendered.canvas || null;
  if (!sourceCanvas) {
    const sourceImage = await loadImage(rendered.bytes);
    sourceCanvas = createCanvas(sourceImage.width, sourceImage.height);
    sourceCanvas.getContext('2d').drawImage(sourceImage, 0, 0);
  }

  const rotated = rotateCanvas90CwPixelPerfect(sourceCanvas);
  const rotatedBytes = rotated.toBuffer('image/jpeg', 0.82);
  const image = await output.embedJpg(rotatedBytes);
  const page = output.addPage([A4_LANDSCAPE.width, A4_LANDSCAPE.height]);
  const maxW = A4_LANDSCAPE.width - BANK_PRINT_MARGIN * 2;
  const maxH = A4_LANDSCAPE.height - BANK_PRINT_MARGIN * 2;
  // PDF-space aspect after 90° CW: original height becomes width.
  const aspect = (Number(rendered.height) || sourceCanvas.height) / (Number(rendered.width) || sourceCanvas.width || 1);
  let drawW = maxW;
  let drawH = drawW / aspect;
  if (drawH > maxH) {
    drawH = maxH;
    drawW = drawH * aspect;
  }
  const x = BANK_PRINT_MARGIN + (maxW - drawW) / 2;
  const y = BANK_PRINT_MARGIN + (maxH - drawH) / 2;
  page.drawImage(image, { x, y, width: drawW, height: drawH });
  return true;
}

function digitsOnly(value) {
  return String(value || '').replace(/\D/g, '');
}

function normalizeAccount(value) {
  return digitsOnly(value).replace(/^0+/, '') || digitsOnly(value);
}

/** Uppercase letters/spaces only — used to match names inside messy PDF text. */
function normalizePersonName(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactPdfText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function uniqueSorted(numbers) {
  return [...new Set(numbers)].sort((a, b) => a - b);
}

function addMonths(date, months) {
  const next = new Date(date);
  next.setMonth(next.getMonth() + months);
  return next;
}

function retentionExpiresAt(from = new Date()) {
  return addMonths(from, RETENTION_MONTHS);
}

function notExpiredFilter(now = new Date()) {
  return {
    $or: [
      { expiresAt: { $gt: now } },
      { expiresAt: null },
      { expiresAt: { $exists: false } },
    ],
  };
}

async function extractPageTextsWithPdfJs(buffer, password = '') {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // Copy into a standalone Uint8Array so pdfjs-dist never detaches/mutates the caller's Buffer.
  const data = new Uint8Array(buffer);
  const loadingTask = pdfjs.getDocument({
    data,
    ...(password ? { password } : {}),
    useSystemFonts: true,
    isEvalSupported: false,
    verbosity: 0,
  });
  const doc = await loadingTask.promise;
  const pages = [];
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum += 1) {
    const page = await doc.getPage(pageNum);
    const content = await page.getTextContent();
    const items = (content.items || []).map((item) => {
      const transform = item.transform || [1, 0, 0, 1, 0, 0];
      const str = String(item.str || '');
      return {
        str,
        x: Number(transform[4]) || 0,
        y: Number(transform[5]) || 0,
        width: Number(item.width) || Math.max(str.length * 5, 8),
        height: Number(item.height) || Math.abs(Number(transform[3]) || 0) || 10,
      };
    }).filter((item) => item.str && item.str.trim());
    const text = items.map((item) => item.str.trim()).filter(Boolean).join(' ');
    pages.push({ text, items });
  }
  return pages;
}

async function extractPageTexts(buffer, password = '') {
  try {
    const pages = await extractPageTextsWithPdfJs(buffer, password);
    if (pages.length) return pages;
  } catch (error) {
    const message = String(error?.message || error || '');
    if (/password|encrypted|Encrypt/i.test(message)) {
      throw httpError(400, 'This PDF is password protected. Enter the correct password and try again.');
    }
    // Fallback to pdf-parse if pdfjs-dist fails on an unusual legacy PDF.
    try {
      const pdfParse = require('pdf-parse');
      const pages = [];
      const options = {
        pagerender: async (pageData) => {
          const content = await pageData.getTextContent();
          const items = (content.items || []).map((item) => {
            const transform = item.transform || [1, 0, 0, 1, 0, 0];
            const str = String(item.str || '');
            return {
              str,
              x: Number(transform[4]) || 0,
              y: Number(transform[5]) || 0,
              width: Number(item.width) || Math.max(str.length * 5, 8),
              height: Number(item.height) || Math.abs(Number(transform[3]) || 0) || 10,
            };
          }).filter((item) => item.str && item.str.trim());
          const text = items.map((item) => item.str.trim()).filter(Boolean).join(' ');
          pages.push({ text, items });
          return '';
        },
      };
      if (password) options.password = password;
      await pdfParse(buffer, options);
      if (pages.length) return pages;
    } catch (fallbackError) {
      const fbMsg = String(fallbackError?.message || fallbackError || '');
      if (/password|encrypted|Encrypt/i.test(fbMsg)) {
        throw httpError(400, 'This PDF is password protected. Enter the correct password and try again.');
      }
    }
    throw httpError(400, 'Could not read this PDF. Make sure it is a valid, readable file.');
  }

  throw httpError(400, 'No readable pages were found in this PDF.');
}

function pageTextOf(page) {
  return typeof page === 'string' ? page : String(page?.text || '');
}

function employeeNameTerms(employee) {
  const full = normalizePersonName(employee?.name);
  const terms = [];
  if (full && full.length >= 6) terms.push(full);
  const parts = full.split(' ').filter(Boolean);
  // Allow one truncated NEFT form only when both tokens are meaningful.
  if (parts.length >= 2 && parts[0].length >= 3 && parts[1].length >= 4) {
    terms.push(`${parts[0]} ${parts[1]}`);
  }
  return terms;
}

function textHasEmployeeName(pageText, employee) {
  const upper = compactPdfText(pageText).toUpperCase();
  if (!upper) return false;
  return employeeNameTerms(employee).some((term) => upper.includes(term));
}

function compactPersonKey(value) {
  return normalizePersonName(value).replace(/\s+/g, '');
}

/** Secondary name check only — never used to assign location by itself. */
function namesLooselyMatch(pdfName, dbName) {
  const a = compactPersonKey(pdfName);
  const b = compactPersonKey(dbName);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 8 && b.length >= 8 && (a.includes(b) || b.includes(a))) return true;
  // "SHER BAHADUR SINGH" vs "Sher Bahadur"
  if (a.startsWith(b) || b.startsWith(a)) return true;
  return false;
}

function logStatutoryMatch(details) {
  console.log('[statutory-match]', JSON.stringify(details));
}

/**
 * Parse ESIC contribution rows from page text.
 * status: paid | left_service | zero_wages | on_leave
 */
function parseEsicMemberRows(pageText) {
  const compact = compactPdfText(pageText);
  const rows = [];
  const seenIp = new Set();

  const pushRow = (row) => {
    const ip = digitsOnly(row.ip);
    if (ip.length !== 10 || seenIp.has(ip)) return;
    seenIp.add(ip);
    rows.push({
      pdfName: normalizePersonName(row.pdfName),
      serial: row.serial,
      ip,
      status: row.status,
      wages: Number(row.wages) || 0,
    });
  };

  const leftRe = /([A-Z][A-Z .']{2,60}?)\s+(\d{1,3})\s+(\d{10})\s+0\.00\s+Left Service\s*-\s*([0-9.]+)/gi;
  let match = leftRe.exec(compact);
  while (match) {
    pushRow({
      pdfName: match[1],
      serial: match[2],
      ip: match[3],
      status: 'left_service',
      wages: match[4],
    });
    match = leftRe.exec(compact);
  }

  const leaveRe = /([A-Z][A-Z .']{2,60}?)\s+(\d{1,3})\s+(\d{10})\s+0\.00\s+On Leave/gi;
  match = leaveRe.exec(compact);
  while (match) {
    pushRow({
      pdfName: match[1],
      serial: match[2],
      ip: match[3],
      status: 'on_leave',
      wages: 0,
    });
    match = leaveRe.exec(compact);
  }

  const paidRe = /([A-Z][A-Z .']{2,60}?)\s+(\d{1,3})\s+(\d{10})\s+([0-9.]+)\s+-\s+-\s+([0-9.]+)/gi;
  match = paidRe.exec(compact);
  while (match) {
    const wages = Number(match[5]) || 0;
    pushRow({
      pdfName: match[1],
      serial: match[2],
      ip: match[3],
      status: wages > 0 ? 'paid' : 'zero_wages',
      wages,
    });
    match = paidRe.exec(compact);
  }

  // Last row on a contribution page often ends at the IP, with wages printed before the name.
  recoverTrailingEsicRows(compact, seenIp, pushRow);

  return rows;
}

/** Recover a contribution row whose IP is the last token on the page. */
function recoverTrailingEsicRows(compact, seenIp, pushRow) {
  const ipRe = /\b\d{10}\b/g;
  let match = ipRe.exec(compact);
  let previousEnd = 0;
  while (match) {
    const ip = match[0];
    const segmentStart = previousEnd;
    previousEnd = match.index + ip.length;
    if (!seenIp.has(ip)) {
      const before = compact.slice(segmentStart, match.index).trim();
      const head = before.match(/([A-Z][A-Z .']{2,60})\s+(\d{1,3})$/);
      if (head) {
        const pdfName = head[1].trim();
        const serial = head[2];
        const lead = before.slice(0, Math.max(0, before.length - head[0].length)).trim();
        const after = compact.slice(previousEnd, previousEnd + 48);
        const context = `${lead} ${after}`;
        if (/Left Service/i.test(context)) {
          pushRow({ pdfName, serial, ip, status: 'left_service', wages: 0 });
        } else if (/On Leave/i.test(context)) {
          pushRow({ pdfName, serial, ip, status: 'on_leave', wages: 0 });
        } else {
          const wagesBefore = lead.match(/([0-9]+(?:\.[0-9]+)?)\s+(\d{1,3})$/);
          const wagesAfter = after.match(/^\s*([0-9.]+)\s+-\s+-\s+([0-9.]+)/);
          const wages = wagesAfter
            ? Number(wagesAfter[2]) || 0
            : (wagesBefore ? Number(wagesBefore[1]) || 0 : 0);
          pushRow({
            pdfName,
            serial,
            ip,
            status: wages > 0 ? 'paid' : 'zero_wages',
            wages,
          });
        }
      }
    }
    match = ipRe.exec(compact);
  }
}

function isActivePaidEsicStatus(status) {
  return status === 'paid';
}

/** Profile ESIC number vs PDF IP — exact, last-10, or fuzzy half-overlap. */
function esicNumberMatchScore(profileEsic, pdfIp) {
  const have = digitsOnly(profileEsic);
  const want = digitsOnly(pdfIp);
  if (!have || !want) return 0;
  if (have === want) return 100;
  if (have.slice(-10) === want.slice(-10) && want.length >= 10) return 95;
  return accountMatchScore(have, want);
}

function employeeEsicMatches(employee, pdfIp, { minScore = 70 } = {}) {
  return esicNumberMatchScore(employee?.esicNumber, pdfIp) >= minScore;
}

/**
 * ESIC rows match only on the employee IP / ESIC number.
 * Common names and near-miss digits must not pull another location's row into the pack.
 */
function resolveEsicRowEmployee(row, indexes) {
  const pdfIp = digitsOnly(row?.ip);
  if (!pdfIp || pdfIp.length < 10) return null;

  const direct = indexes.esic.get(pdfIp) || (pdfIp.length >= 10 ? indexes.esic.get(pdfIp.slice(-10)) : null);
  if (direct) {
    return { employee: direct, keyType: 'esic_ip' };
  }

  const pool = indexes.employees || [];
  const hits = pool.filter((employee) => {
    const have = digitsOnly(employee.esicNumber);
    if (!have) return false;
    return have === pdfIp || (have.length >= 10 && have.slice(-10) === pdfIp.slice(-10));
  });
  if (hits.length === 1) return { employee: hits[0], keyType: 'esic_ip' };
  return null;
}

function parseNeftAmount(raw) {
  if (!raw) return 0;
  const amount = Number(String(raw).replace(/,/g, ''));
  return Number.isFinite(amount) ? amount : 0;
}

function amountsClose(expected, actual, tolerance = 1) {
  const a = Number(expected) || 0;
  const b = Number(actual) || 0;
  if (a <= 0 || b <= 0) return false;
  return Math.abs(a - b) <= tolerance;
}

/**
 * Score DB account vs NEFT account when digits are truncated / padded / partially wrong.
 * Bank PDFs often print fewer or extra digits — half-overlap is enough to count as related.
 * Returns 0..100.
 */
function accountMatchScore(dbAccount, pdfAccount) {
  const have = digitsOnly(dbAccount);
  const want = digitsOnly(pdfAccount);
  if (!have || !want) return 0;
  if (have === want) return 100;
  if (normalizeAccount(have) === normalizeAccount(want)) return 98;

  // One side is a prefix/suffix/substring of the other (common truncation).
  if (have.includes(want) || want.includes(have)) {
    const shorter = Math.min(have.length, want.length);
    const longer = Math.max(have.length, want.length);
    if (shorter >= 6) return Math.round(70 + 25 * (shorter / longer));
  }

  let prefix = 0;
  while (prefix < have.length && prefix < want.length && have[prefix] === want[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < have.length - prefix
    && suffix < want.length - prefix
    && have[have.length - 1 - suffix] === want[want.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const edgeOverlap = prefix + suffix;
  const minLen = Math.min(have.length, want.length);
  const maxLen = Math.max(have.length, want.length);

  // At least half the shorter account digits line up from ends / shared run.
  if (minLen >= 6 && edgeOverlap >= Math.ceil(minLen / 2)) {
    return Math.round(45 + 40 * (edgeOverlap / maxLen));
  }

  // Sliding window: longest shared digit run (handles missing middle/edge digits).
  let bestRun = 0;
  const short = have.length <= want.length ? have : want;
  const long = have.length <= want.length ? want : have;
  for (let i = 0; i < short.length; i += 1) {
    for (let j = i + 6; j <= short.length; j += 1) {
      if (long.includes(short.slice(i, j))) bestRun = Math.max(bestRun, j - i);
    }
  }
  if (bestRun >= Math.ceil(minLen / 2) && bestRun >= 6) {
    return Math.round(35 + 35 * (bestRun / maxLen));
  }
  return 0;
}

/** True when account digits are related enough despite truncation / mismatch. */
function employeeAccountMatches(employee, account, { minScore = 35 } = {}) {
  return accountMatchScore(employee?.bankAccountNumber, account) >= minScore;
}

function neftBeneficiaryMatchesEmployee(beneficiary, employee) {
  if (!beneficiary || !employee) return false;
  if (namesLooselyMatch(beneficiary, employee.name)) return true;
  const b = normalizePersonName(beneficiary);
  const bCompact = compactPersonKey(beneficiary);
  if (employeeNameTerms(employee).some((term) => (
    b.includes(term) || bCompact.includes(compactPersonKey(term))
  ))) return true;
  const parts = normalizePersonName(employee.name).split(' ').filter(Boolean);
  if (parts.length >= 2) {
    const firstLast = `${parts[0]} ${parts[parts.length - 1]}`;
    if (b.includes(firstLast) || bCompact.includes(compactPersonKey(firstLast))) return true;
  }
  return false;
}

function employeeFirstName(employee) {
  const parts = normalizePersonName(employee?.name).split(' ').filter(Boolean);
  return parts[0] || '';
}

/** NEFT beneficiary first token must match the employee's first name. */
function firstNameMatchesBeneficiary(beneficiary, employee) {
  const first = employeeFirstName(employee);
  if (!first || first.length < 3) return false;
  const bParts = normalizePersonName(beneficiary).split(' ').filter(Boolean);
  if (!bParts.length || bParts[0].length < 3) return false;
  if (bParts[0] === first) return true;
  // Truncation: compact "SHERBAHADUR" vs first "SHER", or NEFT "SHER" vs "SHERBAHADUR".
  const bCompact = compactPersonKey(beneficiary);
  return bCompact.startsWith(first) || first.startsWith(bParts[0]);
}

function pickBestAccountMatches(employees, account, { minScore = 35 } = {}) {
  if (!account || !employees?.length) return [];
  const scored = employees
    .map((employee) => ({
      employee,
      score: accountMatchScore(employee.bankAccountNumber, account),
    }))
    .filter((row) => row.score >= minScore)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return [];
  const best = scored[0].score;
  return scored.filter((row) => row.score >= best - 10);
}

/**
 * Strict, priority-based bank transaction match.
 * Delegates to bankStatementMatchingService (Level 1 Account+IFSC -> Level 2 Account ->
 * Level 3 Name+Location+Supporting; never auto-confirms name-only, masked, or fuzzy matches).
 */
function resolveBankNeftEmployee(txInput, indexes) {
  if (!txInput) return null;
  const bankIndex = indexes?.bankIndex
    || buildBankEmployeeIndex(indexes?.employees || [], {
      locationMap: indexes?.locationMap || new Map(),
      wages: indexes?.wages || new Map(),
    });
  const result = matchBankTransaction({
    beneficiary: txInput.beneficiary,
    accountNumber: txInput.accountNumber ?? txInput.account,
    ifsc: txInput.ifsc ?? txInput.ifscCode ?? txInput.bankRoutingCode,
    maskedAccountLast4: txInput.maskedAccountLast4,
    location: txInput.location,
    amount: txInput.amount,
    phone: txInput.phone,
    aadhaar: txInput.aadhaar,
    rawText: txInput.rawText,
  }, bankIndex);

  if (result.status !== MATCH_STATUS.EXACT_MATCH || !result.matchedEmployee) {
    return null;
  }
  return {
    employee: result.matchedEmployee,
    keyType: result.matchingMethod,
    matchResult: result,
  };
}

/**
 * ECR rows from (often rotated) page items: each member column ≈ one UAN + name fragments.
 */
function parseEcrMemberRows(pageInput) {
  const items = pageInput?.items || [];
  const compact = compactPdfText(pageTextOf(pageInput));
  const rows = [];
  const seen = new Set();

  const uanItems = items
    .map((item) => ({ item, uan: digitsOnly(item.str) }))
    .filter(({ uan }) => uan.length === 12 && /^1\d{11}$/.test(uan))
    .sort((a, b) => (Number(a.item.x) || 0) - (Number(b.item.x) || 0));

  if (uanItems.length) {
    const xs = uanItems.map(({ item }) => Number(item.x) || 0);
    for (let i = 0; i < uanItems.length; i += 1) {
      const { item, uan } = uanItems[i];
      if (seen.has(uan)) continue;
      seen.add(uan);
      const x = Number(item.x) || 0;
      const prevX = i > 0 ? xs[i - 1] : x - 22;
      const nextX = i < xs.length - 1 ? xs[i + 1] : x + 22;
      const left = (prevX + x) / 2;
      const right = (x + nextX) / 2;
      const nameParts = items
        .filter((entry) => {
          const ex = Number(entry.x) || 0;
          return ex >= left && ex < right;
        })
        .map((entry) => String(entry.str || '').trim())
        .filter((str) => {
          if (!str || !/[A-Za-z]/.test(str)) return false;
          const digits = digitsOnly(str);
          if (digits.length === 12 && /^1\d{11}$/.test(digits)) return false;
          if (/^\d+([.,]\d+)?$/.test(str)) return false;
          return true;
        });
      rows.push({
        uan,
        pdfName: normalizePersonName(nameParts.join(' ')),
      });
    }
    return rows;
  }

  for (const uan of compact.match(/\b1\d{11}\b/g) || []) {
    if (seen.has(uan)) continue;
    seen.add(uan);
    rows.push({ uan, pdfName: '' });
  }
  return rows;
}

/**
 * ECR match is UAN-only (employee master UAN ↔ PDF UAN).
 * Never name-match — common names caused random yellow on wrong rows.
 */
function resolveEcrRowEmployee(row, indexes) {
  const pdfUan = digitsOnly(row?.uan);
  if (!pdfUan || pdfUan.length !== 12 || !/^1\d{11}$/.test(pdfUan)) return null;

  const direct = indexes.uan?.get(pdfUan);
  if (direct) return { employee: direct, keyType: 'ecr_uan' };

  // Rare: UAN stored with spaces/extra digits in master — exact digit compare on pool.
  const pool = indexes.employees || [];
  const hits = pool.filter((employee) => digitsOnly(employee.uan) === pdfUan);
  if (hits.length === 1) return { employee: hits[0], keyType: 'ecr_uan' };
  return null;
}

/**
 * Match employees on a page:
 * ECR → employee UAN only,
 * ESIC → IP / ESIC number (not name-only),
 * Bank → name → account → monthly wage cascade on NEFT lines.
 */
function findMatchesInPage(docType, pageInput, indexes, {
  debug = process.env.STATUTORY_MATCH_DEBUG === '1',
} = {}) {
  const matched = new Map();
  /** employeeId → PDF keys (UAN / ESIC IP) resolved on this page — drives yellow highlights. */
  const matchKeysByEmployee = new Map();
  const rememberMatchKey = (employeeId, key) => {
    const digits = digitsOnly(key);
    if (!digits) return;
    if (!matchKeysByEmployee.has(employeeId)) matchKeysByEmployee.set(employeeId, new Set());
    matchKeysByEmployee.get(employeeId).add(digits);
  };
  const attachMatchKeys = () => {
    matched.matchKeysByEmployee = matchKeysByEmployee;
    matched.matchKeys = [...new Set([...matchKeysByEmployee.values()].flatMap((set) => [...set]))];
  };
  const compact = compactPdfText(pageTextOf(pageInput));
  if (compact.length < MIN_PAGE_TEXT_CHARS) {
    attachMatchKeys();
    return matched;
  }

  if (docType === 'epf_ecr') {
    const rows = parseEcrMemberRows(pageInput);
    for (const row of rows) {
      const resolved = resolveEcrRowEmployee(row, indexes);
      if (!resolved?.employee) {
        if (debug) {
          logStatutoryMatch({
            docType,
            pdfExtractedName: row.pdfName || null,
            matchedKey: row.uan,
            keyType: 'ecr_unresolved',
            employeeId: null,
            employeeName: null,
            locationId: null,
            organizationId: null,
            pdfStatus: 'ecr_member',
            unresolved: true,
          });
        }
        continue;
      }

      const { employee, keyType } = resolved;
      const employeeId = String(employee._id);
      matched.set(employeeId, employee);
      rememberMatchKey(employeeId, row.uan);
      if (debug) {
        logStatutoryMatch({
          docType,
          pdfExtractedName: row.pdfName || null,
          matchedKey: row.uan,
          keyType,
          employeeId,
          employeeName: employee.name,
          locationId: employee.locationId ? String(employee.locationId) : null,
          organizationId: employee.organizationId ? String(employee.organizationId) : null,
          pdfStatus: 'ecr_member',
          profileUan: employee.uan || null,
          nameVerified: Boolean(row.pdfName) && (
            namesLooselyMatch(row.pdfName, employee.name)
            || neftBeneficiaryMatchesEmployee(row.pdfName, employee)
          ),
        });
      }
    }
    attachMatchKeys();
    return matched;
  }

  if (docType === 'esic') {
    const rows = parseEsicMemberRows(compact);
    for (const row of rows) {
      // Left Service / zero wages are identified but not treated as active paid matches.
      if (!isActivePaidEsicStatus(row.status)) {
        if (debug) {
          logStatutoryMatch({
            docType,
            pdfExtractedName: row.pdfName,
            matchedKey: row.ip,
            keyType: 'esic_skipped_status',
            employeeId: null,
            employeeName: null,
            locationId: null,
            organizationId: null,
            pdfStatus: row.status,
            wages: row.wages,
          });
        }
        continue;
      }

      const resolved = resolveEsicRowEmployee(row, indexes);
      if (!resolved?.employee) {
        if (debug) {
          logStatutoryMatch({
            docType,
            pdfExtractedName: row.pdfName,
            matchedKey: row.ip,
            keyType: 'esic_unresolved',
            employeeId: null,
            employeeName: null,
            locationId: null,
            organizationId: null,
            pdfStatus: row.status,
            wages: row.wages,
            unresolved: true,
          });
        }
        continue;
      }

      const { employee, keyType } = resolved;
      const employeeId = String(employee._id);
      matched.set(employeeId, employee);
      rememberMatchKey(employeeId, row.ip);
      if (debug) {
        logStatutoryMatch({
          docType,
          pdfExtractedName: row.pdfName,
          matchedKey: row.ip,
          keyType,
          employeeId,
          employeeName: employee.name,
          locationId: employee.locationId ? String(employee.locationId) : null,
          organizationId: employee.organizationId ? String(employee.organizationId) : null,
          pdfStatus: row.status,
          wages: row.wages,
          profileEsic: employee.esicNumber || null,
          nameVerified: namesLooselyMatch(row.pdfName, employee.name)
            || neftBeneficiaryMatchesEmployee(row.pdfName, employee),
        });
      }
    }
    attachMatchKeys();
    return matched;
  }

  // bank_statement — strict priority-based row matching (EXACT_MATCH only).
  const bankIndex = indexes?.bankIndex
    || buildBankEmployeeIndex(indexes?.employees || [], {
      locationMap: indexes?.locationMap || new Map(),
      wages: indexes?.wages || new Map(),
    });

  if (Array.isArray(pageInput?.items) && pageInput.items.length > 0) {
    const pageResult = matchBankStatementPage(pageInput, bankIndex);
    for (const tx of pageResult.transactions) {
      if (tx.status === MATCH_STATUS.EXACT_MATCH && tx.matchedEmployee) {
        matched.set(String(tx.matchedEmployee._id), tx.matchedEmployee);
      }
      if (debug) {
        logStatutoryMatch({
          docType: 'bank_statement',
          status: tx.status,
          matchingLevel: tx.matchingLevel,
          matchingMethod: tx.matchingMethod,
          confidenceScore: tx.confidenceScore,
          matchedAccountNumber: tx.matchedAccountNumber,
          matchedIFSC: tx.matchedIFSC,
          reviewStatus: tx.reviewStatus,
          employeeId: tx.matchedEmployeeId,
          employeeName: tx.matchedEmployee?.name || null,
          locationId: tx.matchedEmployee?.locationId ? String(tx.matchedEmployee.locationId) : null,
          reasons: tx.matchingReasons,
        });
      }
    }
    attachMatchKeys();
    return matched;
  }

  // Fallback when plain page text (no PDF item coordinates) is passed directly
  const neftRegex = /NEFT_OUT:[^/]*\/([^/]*)\/([A-Z]{4}0[A-Z0-9]{6})\/([0-9]{9,20})(?:\s*[-–]\s*([\d,]+\.\d{2}))?/gi;
  let neftMatch = neftRegex.exec(compact);
  while (neftMatch) {
    const beneficiary = neftMatch[1] || '';
    const ifsc = neftMatch[2] || '';
    const accountNumber = neftMatch[3] || '';
    const amount = parseNeftAmount(neftMatch[4]);
    const txMatch = matchBankTransaction({ beneficiary, ifsc, accountNumber, amount }, bankIndex);

    if (txMatch.status === MATCH_STATUS.EXACT_MATCH && txMatch.matchedEmployee) {
      matched.set(String(txMatch.matchedEmployee._id), txMatch.matchedEmployee);
    }
    if (debug) {
      logStatutoryMatch({
        docType: 'bank_statement',
        status: txMatch.status,
        matchingLevel: txMatch.matchingLevel,
        matchingMethod: txMatch.matchingMethod,
        confidenceScore: txMatch.confidenceScore,
        matchedAccountNumber: txMatch.matchedAccountNumber,
        matchedIFSC: txMatch.matchedIFSC,
        reviewStatus: txMatch.reviewStatus,
        employeeId: txMatch.matchedEmployeeId,
        employeeName: txMatch.matchedEmployee?.name || null,
        reasons: txMatch.matchingReasons,
      });
    }
    neftMatch = neftRegex.exec(compact);
  }
  attachMatchKeys();
  return matched;
}

function buildEmployeeIndexes(employees, wages = new Map(), locationMap = new Map()) {
  const uan = new Map();
  const esic = new Map();
  const account = new Map();
  const name = new Map();
  for (const employee of employees) {
    const uanKey = digitsOnly(employee.uan);
    if (uanKey) uan.set(uanKey, employee);
    const esicKey = digitsOnly(employee.esicNumber);
    if (esicKey) {
      esic.set(esicKey, employee);
      if (esicKey.length > 10) esic.set(esicKey.slice(-10), employee);
    }
    const accountKey = normalizeAccount(employee.bankAccountNumber);
    if (accountKey) account.set(accountKey, employee);
    const rawAccount = digitsOnly(employee.bankAccountNumber);
    if (rawAccount && rawAccount !== accountKey) account.set(rawAccount, employee);
    const personName = normalizePersonName(employee.name);
    if (personName) name.set(personName, employee);
  }
  const bankIndex = buildBankEmployeeIndex(employees, { locationMap, wages });
  return { uan, esic, account, name, employees: [...employees], wages, locationMap, bankIndex };
}

/** Monthly FORM XVII net payment by employee id — used to break duplicate bank-name matches. */
async function loadMonthlyWageIndex(month, uploadedBy) {
  const wages = new Map();
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) return wages;
  try {
    const { calculateBankPayments } = require('./payrollService');
    const user = { role: 'admin', _id: uploadedBy, id: uploadedBy };
    const payments = await calculateBankPayments(user, { month });
    for (const row of payments.rows || []) {
      const id = String(row.employeeId || '');
      const amount = Number(row.amount) || 0;
      if (!id || amount <= 0) continue;
      wages.set(id, amount);
    }
  } catch (error) {
    console.warn('Bank wage index unavailable for matching:', error.message || error);
  }
  return wages;
}

function matchTermsForEmployees(employees, extraKeys = []) {
  const terms = new Set();
  for (const employee of employees) {
    for (const term of employeeNameTerms(employee)) terms.add(term);
    const uan = digitsOnly(employee.uan);
    if (uan.length >= 10) terms.add(uan);
    const esic = digitsOnly(employee.esicNumber);
    if (esic.length >= 9) {
      terms.add(esic);
      if (esic.length > 10) terms.add(esic.slice(-10));
    }
    const account = digitsOnly(employee.bankAccountNumber);
    if (account.length >= 9) {
      terms.add(account);
      terms.add(normalizeAccount(account));
    }
  }
  for (const key of extraKeys || []) {
    const digits = digitsOnly(key);
    if (digits.length >= 9) {
      terms.add(digits);
      if (digits.length > 10) terms.add(digits.slice(-10));
    }
  }
  return [...terms].filter(Boolean);
}

function itemMatchesTerm(itemText, term) {
  const upper = normalizePersonName(itemText);
  const digits = digitsOnly(itemText);
  if (term && /^\d+$/.test(term)) {
    if (!digits) return false;
    // Avoid wage/serial false positives — only accept strong digit identity.
    if (digits === term) return true;
    if (term.length >= 10 && digits.includes(term)) return true;
    if (digits.length >= 10 && term.includes(digits)) return true;
    return false;
  }
  if (!upper || !term) return false;
  const compactUpper = upper.replace(/\s+/g, '');
  const compactTerm = term.replace(/\s+/g, '');
  return upper === term
    || upper.includes(term)
    || compactUpper.includes(compactTerm)
    || (compactTerm.includes(compactUpper) && compactUpper.length >= 8);
}

function pageRotationOf(sourceDoc, pageIndex) {
  try {
    return Number(sourceDoc.getPage(pageIndex).getRotation()?.angle) || 0;
  } catch (_) {
    return 0;
  }
}

function ecrUanTargets(employees, extraKeys = []) {
  const targets = new Set();
  for (const employee of employees || []) {
    const uan = digitsOnly(employee.uan);
    if (uan.length === 12 && /^1\d{11}$/.test(uan)) targets.add(uan);
  }
  for (const key of extraKeys || []) {
    const uan = digitsOnly(key);
    if (uan.length === 12 && /^1\d{11}$/.test(uan)) targets.add(uan);
  }
  return targets;
}

/**
 * ECR PDFs are often Rotate=90: each employee is a vertical strip (same X) in PDF space,
 * which appears as a horizontal table row on screen. Highlight by matched UAN column only.
 */
function highlightRectsForRotatedEcr(items, employees, extraKeys = []) {
  const uanTargets = ecrUanTargets(employees, extraKeys);
  if (!uanTargets.size || !items?.length) return [];

  const uanItems = items
    .map((item) => ({ item, uan: digitsOnly(item.str) }))
    .filter(({ uan }) => uan.length === 12 && /^1\d{11}$/.test(uan))
    .sort((a, b) => (Number(a.item.x) || 0) - (Number(b.item.x) || 0));

  if (!uanItems.length) return [];

  const xs = uanItems.map(({ item }) => Number(item.x) || 0);
  const rects = [];

  for (let i = 0; i < uanItems.length; i += 1) {
    const { item, uan } = uanItems[i];
    if (!uanTargets.has(uan)) continue;

    const x = Number(item.x) || 0;
    const prevX = i > 0 ? xs[i - 1] : x - Math.max(Number(item.width) || 20, 20);
    const nextX = i < xs.length - 1 ? xs[i + 1] : x + Math.max(Number(item.width) || 20, 20);
    const left = (prevX + x) / 2;
    const right = (x + nextX) / 2;
    const colPad = 1.5;
    const colLeft = left + colPad;
    const colWidth = Math.max(right - left - colPad * 2, 12);

    const colItems = items.filter((entry) => {
      const ex = Number(entry.x) || 0;
      return ex >= colLeft - 2 && ex <= colLeft + colWidth + 2;
    });
    const ys = colItems.length
      ? colItems.map((entry) => Number(entry.y) || 0)
      : [Number(item.y) || 0];
    const minY = Math.min(...ys) - 4;
    const maxY = Math.max(...ys) + Math.max(Number(item.height) || 10, 10) + 4;

    rects.push({
      x: colLeft,
      y: Math.max(0, minY),
      width: colWidth,
      height: Math.max(maxY - minY, 24),
    });
  }

  return rects;
}

/**
 * ECR yellow highlight: UAN only (never name / account).
 * Supports rotated column layout and normal horizontal member rows.
 */
function highlightRectsForEcr(items, employees, pageWidth = 595, options = {}) {
  const extraKeys = Array.isArray(options.matchKeys) ? options.matchKeys : [];
  const uanTargets = ecrUanTargets(employees, extraKeys);
  if (!uanTargets.size || !items?.length) return [];

  const rotation = ((Number(options.rotation) || 0) % 360 + 360) % 360;
  const allUanItems = items
    .map((item) => ({ item, uan: digitsOnly(item.str) }))
    .filter(({ uan }) => uan.length === 12 && /^1\d{11}$/.test(uan));
  const ys = allUanItems.map(({ item }) => Number(item.y) || 0);
  const ySpread = ys.length ? Math.max(...ys) - Math.min(...ys) : 0;
  // Rotated ECR: many UANs sit on one horizontal band (same Y in PDF space).
  const useColumns = rotation === 90 || rotation === 270
    || (allUanItems.length >= 3 && ySpread < 50);

  if (useColumns) {
    return highlightRectsForRotatedEcr(items, employees, extraKeys);
  }

  const rowMap = new Map();
  for (const item of items) {
    const key = Math.round(Number(item.y) || 0);
    if (!rowMap.has(key)) rowMap.set(key, []);
    rowMap.get(key).push(item);
  }

  const rects = [];
  for (const rowItems of rowMap.values()) {
    const rowDigits = digitsOnly(rowItems.map((item) => item.str).join(''));
    const hit = [...uanTargets].some((uan) => rowDigits.includes(uan));
    if (!hit) continue;
    const uanHits = rowDigits.match(/1\d{11}/g) || [];
    if (uanHits.length > 2) continue;
    rects.push(rowRectFromItems(rowItems, pageWidth));
  }
  return rects;
}

function rowRectFromItems(rowItems, pageWidth = 595) {
  const minX = Math.min(...rowItems.map((item) => Number(item.x) || 0));
  const maxX = Math.max(...rowItems.map((item) => (Number(item.x) || 0) + (Number(item.width) || 0)));
  const minY = Math.min(...rowItems.map((item) => Number(item.y) || 0));
  const height = Math.max(...rowItems.map((item) => Number(item.height) || 0), 10);
  const left = Math.max(8, minX - 4);
  const width = Math.max(maxX - left + 8, 120);
  return {
    x: left,
    y: Math.max(0, minY - 2),
    width: Math.min(width, Math.max(pageWidth - left - 8, width)),
    height: height + 4,
  };
}

/**
 * Bank PDFs wrap each NEFT across 2–3 text lines, e.g.
 *   NEFT_OUT:…/SHER BAHADUR
 *   SING/UBIN0549274/492702010017573
 * Group from each NEFT_OUT start down to the next NEFT_OUT.
 */
function collectNeftOutBands(items) {
  const starts = items
    .filter((item) => /NEFT_OUT:/i.test(String(item.str || '')))
    .sort((a, b) => (Number(b.y) || 0) - (Number(a.y) || 0));
  if (!starts.length) return [];

  const bands = [];
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i];
    const startY = Number(start.y) || 0;
    const nextStartY = i + 1 < starts.length ? (Number(starts[i + 1].y) || 0) : startY - 80;
    const minY = Math.max(nextStartY + 0.5, startY - 72);
    const bandItems = items.filter((item) => {
      const y = Number(item.y) || 0;
      return y <= startY + 1.5 && y >= minY;
    });
    bands.push({
      start,
      items: bandItems,
      text: bandItems.map((item) => String(item.str || '')).join(' '),
    });
  }
  return bands;
}

/** Parse beneficiary + account from a multi-line NEFT band. */
function parseNeftBand(bandText) {
  const text = String(bandText || '');
  const ifscAcc = /\/([A-Z]{4}0[A-Z0-9]{6})\/([0-9]{9,18})/i.exec(text);
  if (!ifscAcc) return null;
  const account = digitsOnly(ifscAcc[2]);
  const head = text.slice(0, ifscAcc.index);
  const namePart = /NEFT_OUT:[^/]*\/(.*)$/i.exec(head);
  const beneficiary = normalizePersonName(namePart?.[1] || head);
  if (!account || account.length < 9) return null;
  return { beneficiary, account };
}

/**
 * Bank highlight: full transaction-row yellow highlight ONLY for confirmed
 * EXACT_MATCH transactions belonging to the target employees.
 */
function highlightRectsForBankRows(items, employees, pageWidth = 595, options = {}) {
  if (!employees?.length || !items?.length) return [];
  return highlightRectsForBankStatementPage(
    { items },
    employees,
    options.bankIndex || {
      pageWidth,
      pageHeight: options.pageHeight || 842,
      locationMap: options.locationMap || new Map(),
      wages: options.wages || new Map(),
    },
  );
}

/** ESIC yellow highlight: matched IP number only. Names repeat across locations. */
function highlightRectsForEsic(items, employees, pageWidth = 595, extraKeys = []) {
  const targets = new Set();
  for (const employee of employees || []) {
    const ip = digitsOnly(employee?.esicNumber);
    if (ip.length >= 10) targets.add(ip.slice(-10));
  }
  for (const key of extraKeys || []) {
    const ip = digitsOnly(key);
    if (ip.length >= 10) targets.add(ip.slice(-10));
  }
  if (!targets.size || !items?.length) return [];

  const rowMap = new Map();
  for (const item of items) {
    const key = Math.round(Number(item.y) || 0);
    if (!rowMap.has(key)) rowMap.set(key, []);
    rowMap.get(key).push(item);
  }

  const rects = [];
  for (const rowItems of rowMap.values()) {
    const rowDigits = digitsOnly(rowItems.map((item) => item.str).join(''));
    const hit = [...targets].some((ip) => rowDigits.includes(ip));
    if (!hit) continue;
    rects.push(rowRectFromItems(rowItems, pageWidth));
  }
  return rects;
}

/** Normal (unrotated) pages — yellow bars on horizontal rows for this location's employees only. */
function highlightRectsForHorizontalRows(items, employees, pageWidth = 595, extraKeys = []) {
  const terms = matchTermsForEmployees(employees, extraKeys);
  if (!terms.length || !items?.length) return [];

  const rowMap = new Map();
  for (const item of items) {
    const key = Math.round(Number(item.y) || 0);
    if (!rowMap.has(key)) rowMap.set(key, []);
    rowMap.get(key).push(item);
  }

  const rects = [];
  for (const rowItems of rowMap.values()) {
    const rowText = rowItems.map((item) => item.str).join(' ');
    const rowCompact = rowItems.map((item) => item.str).join('');
    const hit = terms.some((term) => (
      itemMatchesTerm(rowText, term)
      || itemMatchesTerm(rowCompact, term)
      || normalizePersonName(rowText).includes(term)
      || ( /^\d+$/.test(term) && term.length >= 10 && digitsOnly(rowCompact).includes(term) )
    ));
    if (!hit) continue;

    // Skip mega-buckets that clearly merged many employees (rotated/columnar mis-group).
    const uanHits = rowCompact.match(/\b1\d{11}\b/g) || [];
    if (uanHits.length > 2) continue;

    rects.push(rowRectFromItems(rowItems, pageWidth));
  }
  return rects;
}

/** Yellow highlight only on matched employees (handles rotated ECR columns). */
function highlightRectsForEmployees(items, employees, pageWidth = 595, options = {}) {
  if (!employees?.length || !items?.length) return [];
  const rotation = ((Number(options.rotation) || 0) % 360 + 360) % 360;
  const extraKeys = Array.isArray(options.matchKeys) ? options.matchKeys : [];
  if (options.docType === 'bank_statement') {
    return highlightRectsForBankRows(items, employees, pageWidth, options);
  }
  if (options.docType === 'epf_ecr') {
    return highlightRectsForEcr(items, employees, pageWidth, {
      ...options,
      matchKeys: extraKeys,
      rotation,
    });
  }
  if (options.docType === 'esic') {
    return highlightRectsForEsic(items, employees, pageWidth, extraKeys);
  }
  if (rotation === 90 || rotation === 270) {
    return highlightRectsForRotatedEcr(items, employees, extraKeys);
  }
  return highlightRectsForHorizontalRows(items, employees, pageWidth, extraKeys);
}

async function imageLooksBlank(imageBuffer) {
  if (!imageBuffer?.length) return true;
  try {
    const image = await loadImage(imageBuffer);
    const { createCanvas } = require('@napi-rs/canvas');
    const canvas = createCanvas(image.width, image.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const data = ctx.getImageData(0, 0, image.width, image.height).data;
    let sum = 0;
    let samples = 0;
    let nonWhite = 0;
    for (let i = 0; i < data.length; i += 32) {
      const avg = (data[i] + data[i + 1] + data[i + 2]) / 3;
      sum += avg;
      samples += 1;
      if (avg < 245) nonWhite += 1;
    }
    if (!samples) return true;
    const mean = sum / samples;
    // Encrypted bank pages often rasterize as nearly-white sheets.
    return mean > 242 && nonWhite < samples * 0.08;
  } catch (_) {
    return true;
  }
}

function drawHighlights(page, rects) {
  for (const rect of rects) {
    page.drawRectangle({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      color: HIGHLIGHT_YELLOW,
      opacity: 0.75,
      blendMode: BlendMode.Multiply,
      borderWidth: 0,
    });
  }
}

async function pageHasExtractableText(buffer) {
  if (!buffer?.length) return false;
  try {
    const pages = await extractPageTextsWithPdfJs(buffer);
    const chars = pages.reduce((sum, page) => sum + String(page?.text || '').length, 0);
    return chars >= MIN_PAGE_TEXT_CHARS;
  } catch (_) {
    return false;
  }
}

async function loadSourcePdf(buffer, password = '') {
  try {
    return await PDFDocument.load(buffer, {
      ignoreEncryption: true,
      updateMetadata: false,
      ...(password ? { password } : {}),
    });
  } catch (error) {
    const message = String(error?.message || error || '');
    if (/password|encrypted|Encrypt/i.test(message)) {
      throw httpError(400, 'This PDF is password protected. Enter the correct password and try again.');
    }
    throw httpError(400, 'Could not open this PDF for page extraction.');
  }
}

function pageSizeOf(sourceDoc, pageIndex) {
  try {
    return sourceDoc.getPage(pageIndex).getSize();
  } catch (_) {
    return { width: 595, height: 842 };
  }
}

async function addOriginalPageWithHighlights(output, {
  sourceDoc,
  sourceBuffer,
  password,
  pageIndex,
  pageData,
  employees,
  copyUsableCache,
  sourceKey,
  renderDocCache,
  forceInclude = false,
  docType = '',
  precomputedHighlights = null,
  bankIndex = null,
  matchKeys = [],
}) {
  if (!forceInclude && !employees?.length) return false;
  if (pageTextOf(pageData).length < MIN_PAGE_TEXT_CHARS && !forceInclude) return false;

  const pageSize = pageSizeOf(sourceDoc, pageIndex);
  const rotation = pageRotationOf(sourceDoc, pageIndex);
  const highlightOpts = {
    rotation,
    pageHeight: pageSize.height || 842,
    docType,
    bankIndex,
    matchKeys,
  };
  const hasPrecomputed = Array.isArray(precomputedHighlights);
  let highlights = hasPrecomputed
    ? precomputedHighlights
    : highlightRectsForEmployees(
      pageData?.items || [],
      employees || [],
      pageSize.width || 595,
      highlightOpts,
    );
  // No yellow row = no confirmed match on this page. Skip empty / unmatched extras
  // from other ESIC PDFs. Bank header pages use forceInclude.
  if (!highlights.length && !forceInclude) {
    return false;
  }

  let canCopy = copyUsableCache.get(sourceKey);
  if (canCopy === undefined && sourceDoc) {
    try {
      const probe = await PDFDocument.create();
      const [copied] = await probe.copyPages(sourceDoc, [pageIndex]);
      probe.addPage(copied);
      const probeBytes = Buffer.from(await probe.save({ useObjectStreams: false }));
      canCopy = await pageHasExtractableText(probeBytes);
    } catch (_) {
      canCopy = false;
    }
    copyUsableCache.set(sourceKey, canCopy);
  }

  if (canCopy && sourceDoc) {
    const [page] = await output.copyPages(sourceDoc, [pageIndex]);
    output.addPage(page);
    if (!hasPrecomputed && !highlights.length) {
      highlights = highlightRectsForEmployees(
        pageData?.items || [],
        employees,
        page.getSize().width || 595,
        {
          rotation: page.getRotation()?.angle || rotation,
          pageHeight: page.getSize().height,
          docType,
          bankIndex,
          matchKeys,
        },
      );
    }
    drawHighlights(page, highlights);
    return true;
  }

  // Encrypted bank PDFs cannot be copied via pdf-lib — rasterize the ORIGINAL page with MuPDF
  // as lossless PNG so text and highlights stay sharp.
  if (sourceBuffer?.length) {
    try {
      let renderDoc = renderDocCache?.get(sourceKey);
      if (!renderDoc) {
        const mupdf = await loadMupdf();
        renderDoc = openPdfDocument(mupdf, sourceBuffer, password);
        renderDocCache?.set(sourceKey, renderDoc);
      }
      const rendered = await renderPdfPageImage(sourceBuffer, pageIndex, {
        password,
        // 144 DPI + bright yellow with multiply blend; compact JPEG 0.82 embed keeps PDFs well under 10 MB.
        scale: 2,
        returnCanvas: true,
        highlightFill: 'rgba(255, 238, 88, 0.95)',
        highlights,
        doc: renderDoc,
      });
      const blankProbe = rendered.canvas
        ? rendered.canvas.toBuffer('image/jpeg', 0.5)
        : rendered.bytes;
      if (!(await imageLooksBlank(blankProbe))) {
        return addBankImagePageForPrint(output, rendered);
      }
    } catch (error) {
      console.warn('Original PDF page render failed:', error.message || error);
    }
  }

  // Do not fabricate text-replica pages — skip if the original page cannot be preserved.
  return false;
}

async function buildLocationPdf(sourceDocs, sourcePages, sourceBuffers, pageRefs, {
  password = '',
  docType = '',
  bankIndex = null,
} = {}) {
  const output = await PDFDocument.create();
  let kept = 0;
  const keptPageNumbers = [];
  const copyUsableCache = new Map();
  const renderDocCache = new Map();

  for (const ref of pageRefs) {
    const employees = ref.employees || [];
    const forceInclude = Boolean(ref.forceInclude);
    if (!forceInclude && !employees.length) continue;
    const pageData = sourcePages[ref.sourceIndex]?.[ref.pageIndex];
    if (!forceInclude && pageTextOf(pageData).length < MIN_PAGE_TEXT_CHARS) continue;
    if (!pageData && !sourceBuffers[ref.sourceIndex]) continue;

    const ok = await addOriginalPageWithHighlights(output, {
      sourceDoc: sourceDocs[ref.sourceIndex],
      sourceBuffer: sourceBuffers[ref.sourceIndex],
      password,
      pageIndex: ref.pageIndex,
      pageData: pageData || { text: '', items: [] },
      employees,
      copyUsableCache,
      sourceKey: String(ref.sourceIndex),
      renderDocCache,
      forceInclude,
      docType,
      precomputedHighlights: Array.isArray(ref.highlightRects) ? ref.highlightRects : null,
      bankIndex,
      matchKeys: Array.isArray(ref.matchKeys) ? ref.matchKeys : [],
    });
    if (!ok) continue;
    kept += 1;
    keptPageNumbers.push(ref.pageIndex + 1);
  }

  if (!kept) return null;
  return {
    buffer: Buffer.from(await output.save({ useObjectStreams: true })),
    pageCount: kept,
    pageNumbers: uniqueSorted(keptPageNumbers),
  };
}

function statutoryPublicId({ docType, month, locationId, kind = 'location' }) {
  const stamp = Date.now().toString(36);
  return `${STATUTORY_FOLDER}/${kind}/${docType}/${month}/${locationId || 'source'}_${stamp}`;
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
        reject(httpError(502, 'Unable to download the stored PDF from Cloudinary.'));
        return;
      }
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve(Buffer.concat(chunks)));
    });
    request.on('error', () => reject(httpError(502, 'Unable to download the stored PDF from Cloudinary.')));
  });
}

const MAX_CLOUDINARY_RAW_BYTES = 9.5 * 1024 * 1024;

async function storeStatutoryBuffer(buffer, { publicId, fileName, mimeType }) {
  if (isCloudinaryConfigured() && buffer.length <= MAX_CLOUDINARY_RAW_BYTES) {
    try {
      const uploaded = await uploadStatutoryFile(buffer, { publicId, fileName, mimeType });
      return {
        cloudinaryPublicId: uploaded.publicId || '',
        cloudinaryUrl: uploaded.url || '',
        size: uploaded.bytes || buffer.length,
        resourceType: uploaded.resourceType || 'raw',
        file: buffer,
      };
    } catch (error) {
      console.warn(
        `Cloudinary upload skipped for ${fileName || publicId} (${buffer.length} bytes), storing in MongoDB fallback:`,
        error.message || error,
      );
    }
  }
  return {
    cloudinaryPublicId: '',
    cloudinaryUrl: '',
    size: buffer.length,
    resourceType: 'raw',
    file: buffer,
  };
}

async function deleteStoredPdf(doc) {
  if (doc?.cloudinaryPublicId) {
    await deleteStatutoryPdf(doc.cloudinaryPublicId, doc.cloudinaryResourceType || 'raw');
  }
}

function mapSourceRow(row) {
  return {
    id: String(row._id),
    month: row.month,
    docType: row.docType,
    fileName: row.fileName,
    size: row.size,
    pageCount: row.pageCount || 0,
    locationCount: row.locationCount || 0,
    matchedEmployeeCount: row.matchedEmployeeCount || 0,
    matchedPages: row.matchedPages || 0,
    sourceFileNames: row.sourceFileNames || [],
    cloudinaryUrl: row.cloudinaryUrl || '',
    mimeType: row.mimeType || '',
    expiresAt: row.expiresAt,
    updatedAt: row.updatedAt,
  };
}

/** Load every stored source PDF for a month+type (2–N uploads) for a full rematch. */
async function loadMonthSourceFiles(month, docType) {
  const sources = await StatutorySourceUpload.find({
    month,
    docType,
    ...notExpiredFilter(),
  })
    .select('+file fileName mimeType cloudinaryPublicId cloudinaryUrl cloudinaryResourceType')
    .sort({ createdAt: 1 });

  const files = [];
  for (const source of sources) {
    try {
      const buffer = await resolveDocumentBuffer(source);
      if (!buffer?.length) continue;
      files.push({
        buffer,
        originalname: source.fileName || `${docType}.pdf`,
        mimetype: source.mimeType || 'application/pdf',
      });
    } catch (error) {
      console.warn(
        `Could not load source ${source.fileName || source._id} for rematch:`,
        error.message || error,
      );
    }
  }
  return files;
}

async function countPdfPagesSafe(buffer, password = '') {
  if (!buffer?.length) return 0;
  try {
    const pages = await extractPageTexts(buffer, password);
    return pages.length;
  } catch (_) {
    try {
      const doc = await loadSourcePdf(buffer, password);
      return doc.getPageCount();
    } catch {
      return 0;
    }
  }
}

/** Append new source files for the month — previous uploads are kept. */
async function appendSourceUploads({ month, docType, files, uploadedBy, expiresAt, stats }) {
  const saved = [];
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    const fileName = file.originalname || `${docType}-${month}-${Date.now().toString(36)}-${index + 1}`;
    const mimeType = contentTypeForUpload(fileName, file.mimetype);
    const stored = await storeStatutoryBuffer(file.buffer, {
      publicId: statutoryPublicId({ docType, month, locationId: `src${Date.now().toString(36)}${index}`, kind: 'source' }),
      fileName,
      mimeType,
    });
    const pageCount = stats.pageCounts?.[index] || 0;
    const row = await StatutorySourceUpload.create({
      month,
      docType,
      fileName,
      mimeType,
      size: stored.size,
      file: stored.file,
      cloudinaryPublicId: stored.cloudinaryPublicId,
      cloudinaryUrl: stored.cloudinaryUrl,
      cloudinaryResourceType: stored.resourceType,
      expiresAt,
      pageCount,
      locationCount: stats.locationCount || 0,
      matchedEmployeeCount: stats.matchedEmployeeCount || 0,
      matchedPages: stats.matchedPages || 0,
      sourceFileNames: [fileName],
      ...(stats.statementHeaders?.[index] ? { statementHeader: stats.statementHeaders[index] } : {}),
      uploadedBy,
    });
    saved.push(mapSourceRow(row));
  }
  return saved;
}

async function mergePdfBuffers(existingBuffer, newBuffer) {
  const output = await PDFDocument.create();
  if (existingBuffer?.length) {
    const existingPdf = await PDFDocument.load(existingBuffer, { ignoreEncryption: true, updateMetadata: false });
    const pages = await output.copyPages(existingPdf, existingPdf.getPageIndices());
    pages.forEach((page) => output.addPage(page));
  }
  const nextPdf = await PDFDocument.load(newBuffer, { ignoreEncryption: true, updateMetadata: false });
  const nextPages = await output.copyPages(nextPdf, nextPdf.getPageIndices());
  nextPages.forEach((page) => output.addPage(page));
  return Buffer.from(await output.save());
}

async function loadExistingLocationBuffer(existing) {
  if (!existing) return null;
  if (existing.file?.length) return existing.file;
  if (existing.cloudinaryUrl) {
    try {
      return await fetchUrlBuffer(existing.cloudinaryUrl);
    } catch (error) {
      console.warn('Could not load existing location PDF for merge:', error.message || error);
    }
  }
  return null;
}

/**
 * Store a month-level PDF that is shared by every location (no employee matching / page split).
 */
async function distributeGlobalStatutoryDocuments({
  docType,
  month,
  files,
  password = '',
  uploadedBy,
  persistSources = true,
}) {
  const expiresAt = retentionExpiresAt();
  const sourceFileNames = [];
  const pageCounts = [];
  let totalPages = 0;
  let pdfFileCount = 0;

  for (let sourceIndex = 0; sourceIndex < files.length; sourceIndex += 1) {
    const file = files[sourceIndex];
    sourceFileNames.push(file.originalname || `file-${sourceIndex + 1}`);
    if (!isPdfUpload(file)) {
      pageCounts.push(0);
      continue;
    }
    pdfFileCount += 1;
    const sourcePdf = await loadSourcePdf(file.buffer, password);
    const count = sourcePdf.getPageCount();
    pageCounts.push(count);
    totalPages += count;
  }

  if (persistSources) {
    await appendSourceUploads({
      month,
      docType,
      files,
      uploadedBy,
      expiresAt,
      stats: {
        pageCounts,
        locationCount: 0,
        matchedEmployeeCount: 0,
        matchedPages: totalPages,
      },
    });
  }

  const sources = (await StatutorySourceUpload.find({
    month,
    docType,
    ...notExpiredFilter(),
  }).select('-file').sort({ createdAt: -1 }).lean()).map(mapSourceRow);

  return {
    docType,
    month,
    sourceFileNames,
    totalPages,
    matchedPages: totalPages,
    locationCount: 0,
    employeeCount: 0,
    retentionMonths: RETENTION_MONTHS,
    expiresAt,
    global: true,
    warning: pdfFileCount
      ? undefined
      : 'Files uploaded. Prefer PDF so pages are counted for Get all documents.',
    sources,
    locations: [],
  };
}

function looksLikePdfBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 5) return false;
  return buffer.subarray(0, 5).toString('utf8') === '%PDF-';
}

function looksLikePngBuffer(buffer) {
  return Buffer.isBuffer(buffer)
    && buffer.length >= 8
    && buffer[0] === 0x89
    && buffer[1] === 0x50
    && buffer[2] === 0x4e
    && buffer[3] === 0x47;
}

function looksLikeJpegBuffer(buffer) {
  return Buffer.isBuffer(buffer)
    && buffer.length >= 3
    && buffer[0] === 0xff
    && buffer[1] === 0xd8
    && buffer[2] === 0xff;
}

/** Fit an embedded image onto an A4 portrait page with margins. */
async function addImageBufferAsPdfPage(output, buffer, mimeHint = '') {
  const mime = String(mimeHint || '').toLowerCase();
  let image;
  if (mime.includes('png') || looksLikePngBuffer(buffer)) {
    image = await output.embedPng(buffer);
  } else if (mime.includes('jpeg') || mime.includes('jpg') || looksLikeJpegBuffer(buffer)) {
    image = await output.embedJpg(buffer);
  } else {
    // WEBP / other raster — rasterize to PNG via canvas first.
    const sourceImage = await loadImage(buffer);
    const canvas = createCanvas(sourceImage.width, sourceImage.height);
    canvas.getContext('2d').drawImage(sourceImage, 0, 0);
    image = await output.embedPng(canvas.toBuffer('image/png'));
  }

  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 24;
  const maxW = pageWidth - margin * 2;
  const maxH = pageHeight - margin * 2;
  const scale = Math.min(maxW / image.width, maxH / image.height, 1);
  const drawW = image.width * scale;
  const drawH = image.height * scale;
  const page = output.addPage([pageWidth, pageHeight]);
  page.drawImage(image, {
    x: (pageWidth - drawW) / 2,
    y: (pageHeight - drawH) / 2,
    width: drawW,
    height: drawH,
  });
  return true;
}

const A4_PORTRAIT = { width: 595.28, height: 841.89 };

/**
 * Draw one PDF page onto A4 (portrait or landscape), scaled down so Letter /
 * custom challan sizes are not cropped when printing.
 *
 * PDF `/Rotate` is clockwise; pdf-lib drawPage rotate is counterclockwise —
 * bake the opposite angle or ECR pages show upside-down.
 */
async function addPdfPageFittedToA4(output, sourcePage, margin = 10) {
  const pageRotateCw = ((Number(sourcePage.getRotation()?.angle) || 0) % 360 + 360) % 360;
  const drawRotateCcw = (360 - pageRotateCw) % 360;
  const size = sourcePage.getSize();
  const mediaW = size.width;
  const mediaH = size.height;
  const visualW = pageRotateCw === 90 || pageRotateCw === 270 ? mediaH : mediaW;
  const visualH = pageRotateCw === 90 || pageRotateCw === 270 ? mediaW : mediaH;
  const target = visualW > visualH ? A4_LANDSCAPE : A4_PORTRAIT;
  const maxW = target.width - margin * 2;
  const maxH = target.height - margin * 2;
  const scale = Math.min(maxW / visualW, maxH / visualH, 1);
  const drawVisualW = visualW * scale;
  const drawVisualH = visualH * scale;
  const offsetX = (target.width - drawVisualW) / 2;
  const offsetY = (target.height - drawVisualH) / 2;
  const [embedded] = await output.embedPages([sourcePage]);
  const page = output.addPage([target.width, target.height]);

  if (drawRotateCcw === 90) {
    page.drawPage(embedded, {
      x: offsetX + drawVisualW,
      y: offsetY,
      xScale: scale,
      yScale: scale,
      rotate: degrees(90),
    });
    return;
  }
  if (drawRotateCcw === 270) {
    page.drawPage(embedded, {
      x: offsetX,
      y: offsetY + drawVisualH,
      xScale: scale,
      yScale: scale,
      rotate: degrees(270),
    });
    return;
  }
  if (drawRotateCcw === 180) {
    page.drawPage(embedded, {
      x: offsetX + drawVisualW,
      y: offsetY + drawVisualH,
      xScale: scale,
      yScale: scale,
      rotate: degrees(180),
    });
    return;
  }

  page.drawPage(embedded, {
    x: offsetX,
    y: offsetY,
    xScale: scale,
    yScale: scale,
  });
}

/** Append one uploaded source (PDF or image) into an output PDF. Returns pages added. */
async function appendGlobalSourceToPdf(output, buffer, source = {}) {
  if (!buffer?.length) return 0;
  const mimeType = contentTypeForUpload(source.fileName || '', source.mimeType || '');
  const isPdf = mimeType === 'application/pdf' || looksLikePdfBuffer(buffer);

  if (isPdf) {
    const pdf = await PDFDocument.load(buffer, { ignoreEncryption: true, updateMetadata: false });
    const indices = pdf.getPageIndices();
    for (const index of indices) {
      await addPdfPageFittedToA4(output, pdf.getPage(index));
    }
    return indices.length;
  }

  if (
    mimeType.startsWith('image/')
    || looksLikePngBuffer(buffer)
    || looksLikeJpegBuffer(buffer)
  ) {
    await addImageBufferAsPdfPage(output, buffer, mimeType);
    return 1;
  }

  return 0;
}

function normalizeOcrDigits(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[OQD]/g, '0')
    .replace(/[IL|]/g, '1')
    .replace(/Z/g, '2')
    .replace(/S/g, '5')
    .replace(/G/g, '6')
    .replace(/B/g, '8');
}

function hammingDistance(left, right) {
  if (!left || !right || left.length !== right.length) return 99;
  let distance = 0;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) distance += 1;
  }
  return distance;
}

/** 17-digit ESIC employer codes. IP numbers are 10 digits and are ignored. */
function extractEsicEmployerCodeCandidates(text) {
  const normalized = normalizeOcrDigits(text);
  const codes = new Set();
  const labeled = /(?:EMPLOYER'?S?\s*CODE(?:\s*NO\.?)?|USER\s*LOGIN)\s*[:\-]?\s*(\d{17})/g;
  let match = labeled.exec(normalized);
  while (match) {
    codes.add(match[1]);
    match = labeled.exec(normalized);
  }
  const runs = normalized.match(/\d{15,20}/g) || [];
  for (const run of runs) {
    if (run.length === 17) codes.add(run);
    if (run.length > 17) {
      for (let index = 0; index <= run.length - 17; index += 1) {
        codes.add(run.slice(index, index + 17));
      }
    }
  }
  return [...codes];
}

function extractEsicEmployerCodes(text) {
  const labeled = extractEsicEmployerCodeCandidates(text);
  const fromLabel = [];
  const normalized = normalizeOcrDigits(text);
  const labeledRe = /(?:EMPLOYER'?S?\s*CODE(?:\s*NO\.?)?|USER\s*LOGIN)\s*[:\-]?\s*(\d{17})/g;
  let match = labeledRe.exec(normalized);
  while (match) {
    if (!fromLabel.includes(match[1])) fromLabel.push(match[1]);
    match = labeledRe.exec(normalized);
  }
  return fromLabel.length ? fromLabel : labeled.filter((code) => code.length === 17);
}

function employerCodeMatchesLocation(candidate, locationCodes, knownCodes = []) {
  if (!candidate || candidate.length !== 17) return '';
  if (locationCodes.includes(candidate)) return candidate;
  let best = '';
  let bestDistance = 99;
  for (const code of locationCodes) {
    const distance = hammingDistance(candidate, code);
    if (distance < bestDistance) {
      best = code;
      bestDistance = distance;
    }
  }
  if (!best || bestDistance > 2) return '';
  const closerOther = knownCodes.some((code) => code !== best && hammingDistance(candidate, code) < bestDistance);
  return closerOther ? '' : best;
}

function matchedLocationEmployerCodes(text, locationCodes, knownCodes = []) {
  const matched = new Set();
  const normalized = normalizeOcrDigits(text);
  const digits = normalized.replace(/\D/g, '');
  for (const code of locationCodes) {
    if (digits.includes(code) || normalized.includes(code)) matched.add(code);
  }
  for (const candidate of extractEsicEmployerCodeCandidates(text)) {
    const hit = employerCodeMatchesLocation(candidate, locationCodes, knownCodes);
    if (hit) matched.add(hit);
  }
  return [...matched];
}

async function prepareImageForEmployerOcr(buffer) {
  const sharp = require('sharp');
  return sharp(buffer)
    .rotate()
    .grayscale()
    .normalize()
    .resize({ width: 2000, withoutEnlargement: false })
    .sharpen()
    .png()
    .toBuffer();
}

async function ocrEmployerText(buffer) {
  const prepared = await prepareImageForEmployerOcr(buffer);
  const { createWorker } = require('tesseract.js');
  const worker = await createWorker('eng');
  try {
    const { data } = await worker.recognize(prepared);
    return String(data?.text || '');
  } finally {
    await worker.terminate();
  }
}

async function readEsicDocumentText(buffer, mimeType = '') {
  if (!buffer?.length) return '';
  const mime = String(mimeType || '').toLowerCase();
  const pdf = looksLikePdfBuffer(buffer) || mime === 'application/pdf';
  if (pdf) {
    let text = '';
    try {
      const pages = await extractPageTexts(buffer);
      text = pages.map((page) => pageTextOf(page)).join('\n');
    } catch {
      text = '';
    }
    if (extractEsicEmployerCodeCandidates(text).length) return text;
    try {
      const rendered = await renderPdfPageImage(buffer, 0, { scale: 2, format: 'png' });
      if (rendered?.bytes?.length) return `${text}\n${await ocrEmployerText(rendered.bytes)}`;
    } catch {
      return text;
    }
    return text;
  }
  if (mime.startsWith('image/') || looksLikeJpegBuffer(buffer) || looksLikePngBuffer(buffer)) {
    return ocrEmployerText(buffer);
  }
  return '';
}

async function cachedSourceEmployerText(source) {
  const key = `${source._id}:${source.updatedAt ? new Date(source.updatedAt).getTime() : 0}`;
  if (esicEmployerTextCache.has(key)) return esicEmployerTextCache.get(key);
  const pending = (async () => {
    const buffer = await resolveDocumentBuffer(source);
    return readEsicDocumentText(buffer, source.mimeType || '');
  })();
  esicEmployerTextCache.set(key, pending);
  try {
    return await pending;
  } catch (error) {
    esicEmployerTextCache.delete(key);
    throw error;
  }
}

async function getLocationEsicEmployerCodes({ organizationId, locationId, month }) {
  const document = await LocationStatutoryDocument.findOne({
    organizationId,
    locationId,
    month,
    docType: 'esic',
    ...notExpiredFilter(),
  }).select('+file cloudinaryPublicId cloudinaryUrl cloudinaryResourceType mimeType');
  if (!document) return [];
  const buffer = await resolveDocumentBuffer(document);
  const text = await readEsicDocumentText(buffer, document.mimeType || 'application/pdf');
  const labeled = extractEsicEmployerCodes(text);
  return labeled.length ? labeled : extractEsicEmployerCodeCandidates(text).filter((code) => code.length === 17);
}

async function monthKnownEsicEmployerCodes(month) {
  const sources = await StatutorySourceUpload.find({
    month,
    docType: 'esic',
    ...notExpiredFilter(),
  }).select('+file cloudinaryPublicId cloudinaryUrl cloudinaryResourceType mimeType updatedAt');
  const codes = new Set();
  for (const source of sources) {
    try {
      const text = await cachedSourceEmployerText(source);
      for (const code of extractEsicEmployerCodes(text)) codes.add(code);
    } catch (error) {
      console.warn('Could not read ESIC employer code:', error.message || error);
    }
  }
  return [...codes];
}

async function findMatchedEsicTransactionSources({ organizationId, locationId, month }) {
  const locationCodes = await getLocationEsicEmployerCodes({ organizationId, locationId, month });
  if (!locationCodes.length) {
    return { locationCodes, knownCodes: [], sources: [], matchedCodes: [] };
  }
  const knownCodes = await monthKnownEsicEmployerCodes(month);
  const sources = await StatutorySourceUpload.find({
    month,
    docType: { $in: ESIC_TRANSACTION_DOC_TYPES },
    ...notExpiredFilter(),
  }).select('+file cloudinaryPublicId cloudinaryUrl cloudinaryResourceType mimeType fileName updatedAt')
    .sort({ createdAt: 1 });

  const matched = [];
  const matchedCodes = new Set();
  const usedCodes = new Set();
  for (const source of sources) {
    let text = '';
    try {
      text = await cachedSourceEmployerText(source);
    } catch (error) {
      console.warn('Could not read ESIC transaction employer code:', error.message || error);
      continue;
    }
    const hits = matchedLocationEmployerCodes(text, locationCodes, knownCodes.length ? knownCodes : locationCodes);
    const fresh = hits.filter((code) => !usedCodes.has(code));
    if (!fresh.length) continue;
    for (const code of hits) {
      matchedCodes.add(code);
      usedCodes.add(code);
    }
    matched.push(source);
  }
  return {
    locationCodes,
    knownCodes,
    sources: matched,
    matchedCodes: [...matchedCodes],
  };
}

async function getEsicTransactionMatchSummary({ organizationId, locationId, month }) {
  if (!organizationId || !locationId || !month) {
    return { ready: false, employerCodes: [], matchedCodes: [], matchedCount: 0 };
  }
  try {
    const result = await findMatchedEsicTransactionSources({ organizationId, locationId, month });
    return {
      ready: result.sources.length > 0,
      employerCodes: result.locationCodes,
      matchedCodes: result.matchedCodes,
      matchedCount: result.sources.length,
    };
  } catch (error) {
    console.warn('ESIC transaction match skipped:', error.message || error);
    return { ready: false, employerCodes: [], matchedCodes: [], matchedCount: 0 };
  }
}

/** Attach only the ESIC transaction file(s) whose employer code matches this location. Both upload slots are checked. */
async function getMatchedEsicTransactionDocumentFile({ organizationId, locationId, month }) {
  const result = await findMatchedEsicTransactionSources({ organizationId, locationId, month });
  if (!result.locationCodes.length) {
    throw httpError(404, 'No ESIC statement found to match this location employer code.');
  }
  if (!result.sources.length) {
    throw httpError(404, 'No ESIC transaction details match this location employer code.');
  }

  const output = await PDFDocument.create();
  let added = 0;
  for (const source of result.sources) {
    try {
      const buffer = await resolveDocumentBuffer(source);
      added += await appendGlobalSourceToPdf(output, buffer, source);
    } catch (error) {
      console.warn('Could not include matched ESIC transaction file:', error.message || error);
    }
  }
  if (!added) {
    throw httpError(404, 'No readable ESIC transaction file matches this location employer code.');
  }

  return {
    mimeType: 'application/pdf',
    fileName: `esic-transaction-${month}.pdf`,
    file: Buffer.from(await output.save({ useObjectStreams: true, updateFieldAppearances: false })),
  };
}

/** Serve the shared month PDF for global doc types (same file for every location). */
async function getGlobalStatutoryDocumentFile({ month, docType }) {
  const sources = await StatutorySourceUpload.find({
    month,
    docType,
    ...notExpiredFilter(),
  }).select('+file cloudinaryPublicId cloudinaryUrl cloudinaryResourceType mimeType fileName')
    .sort({ createdAt: 1 });

  if (!sources.length) {
    throw httpError(404, 'No global statutory document uploaded for this month.');
  }

  const output = await PDFDocument.create();
  let added = 0;
  for (const source of sources) {
    try {
      const buffer = await resolveDocumentBuffer(source);
      added += await appendGlobalSourceToPdf(output, buffer, source);
    } catch (error) {
      console.warn('Could not include global statutory source:', error.message || error);
    }
  }
  if (!added) {
    throw httpError(404, 'No readable PDF/image for this global statutory document.');
  }

  return {
    mimeType: 'application/pdf',
    fileName: `${docType}-${month}.pdf`,
    file: Buffer.from(await output.save({ useObjectStreams: true, updateFieldAppearances: false })),
  };
}

/**
 * Split uploaded statutory PDFs by location employees, store source + location PDFs (Mongo + Cloudinary).
 */
async function distributeStatutoryDocuments(input) {
  let {
    docType,
    month,
    files,
    password = '',
    uploadedBy,
    persistSources = true,
    replaceLocationDocs = false,
  } = input;
  if (!DOC_TYPES.includes(docType)) {
    throw httpError(400, `Document type must be ${DOC_TYPE_LABEL}.`);
  }
  if (!/^\d{4}-\d{2}$/.test(month)) {
    throw httpError(400, 'Choose a valid month (YYYY-MM).');
  }
  if (!files?.length) {
    throw httpError(400, 'Upload at least one file.');
  }

  if (GLOBAL_DOC_TYPES.includes(docType)) {
    return distributeGlobalStatutoryDocuments({
      docType,
      month,
      files,
      password,
      uploadedBy,
      persistSources,
    });
  }

  const expiresAt = retentionExpiresAt();

  // ESIC / ECR: many PDFs can exist for one month. Save the new upload(s), then
  // rematch EVERY stored source together and rebuild location packs from scratch
  // so unmatched pages from other PDFs are not blindly merged in.
  if (REMATCH_ALL_SOURCE_TYPES.has(docType)) {
    if (persistSources) {
      const incomingPageCounts = [];
      for (const file of files) {
        if (!isPdfUpload(file)) {
          incomingPageCounts.push(0);
          continue;
        }
        incomingPageCounts.push(await countPdfPagesSafe(file.buffer, password));
      }
      await appendSourceUploads({
        month,
        docType,
        files,
        uploadedBy,
        expiresAt,
        stats: {
          pageCounts: incomingPageCounts,
          locationCount: 0,
          matchedEmployeeCount: 0,
          matchedPages: 0,
        },
      });
      persistSources = false;
    }

    files = await loadMonthSourceFiles(month, docType);
    if (!files.length) {
      throw httpError(404, 'No stored PDF data found for this month. Re-upload the statutory PDF files.');
    }
    replaceLocationDocs = true;
  }

  if (replaceLocationDocs) {
    const existingLocations = await LocationStatutoryDocument.find({ month, docType })
      .select('_id cloudinaryPublicId cloudinaryResourceType')
      .lean();
    for (const document of existingLocations) {
      await deleteStoredPdf(document);
      await LocationStatutoryDocument.deleteOne({ _id: document._id });
    }
  }

  const sourceDocs = [];
  const sourcePages = [];
  const sourceBuffers = [];
  const sourceFileNames = [];
  const pageCounts = [];
  const byLocation = new Map();
  let totalPages = 0;
  let matchedPages = 0;
  let pdfFileCount = 0;

  const employees = await Employee.find({
    locationId: { $ne: null },
    status: 'active',
  }).select('_id name organizationId locationId uan esicNumber bankAccountNumber bankRoutingCode bankAccountHolder phone aadhaarNumber status').lean();
  const employeeLocationIds = [...new Set(employees.map((emp) => String(emp.locationId)).filter(Boolean))];
  const preloadedLocations = employeeLocationIds.length
    ? await Location.find({ _id: { $in: employeeLocationIds } }).select('_id name workName opNumber organizationId').lean()
    : [];
  const locationMap = new Map(preloadedLocations.map((location) => [String(location._id), location]));
  const wages = docType === 'bank_statement'
    ? await loadMonthlyWageIndex(month, uploadedBy)
    : new Map();
  const indexes = buildEmployeeIndexes(employees, wages, locationMap);
  const bankMatchSummary = docType === 'bank_statement'
    ? {
      exactMatchCount: 0,
      reviewRequiredCount: 0,
      unmatchedCount: 0,
      nonEmployeeCount: 0,
      reviewRequiredTransactions: [],
    }
    : null;
  const bankTransactionsToSave = [];
  const bankPdfSourceNames = [];
  const statementHeaders = [];

  for (let sourceIndex = 0; sourceIndex < files.length; sourceIndex += 1) {
    const file = files[sourceIndex];
    sourceFileNames.push(file.originalname || `file-${sourceIndex + 1}`);

    // Location page-splitting only works for PDFs; Excel/CSV/images are stored as-is on Cloudinary.
    if (!isPdfUpload(file)) {
      sourceDocs.push(null);
      sourcePages.push([]);
      sourceBuffers.push(null);
      pageCounts.push(0);
      continue;
    }

    pdfFileCount += 1;
    const pageTexts = await extractPageTexts(file.buffer, password);
    const sourcePdf = await loadSourcePdf(file.buffer, password);
    sourceDocs.push(sourcePdf);
    sourcePages.push(pageTexts);
    sourceBuffers.push(file.buffer);
    pageCounts.push(pageTexts.length);
    statementHeaders[sourceIndex] = docType === 'bank_statement'
      ? parseBankStatementHeader(pageTextOf(pageTexts[0]))
      : null;
    totalPages += pageTexts.length;

    for (let pageIndex = 0; pageIndex < pageTexts.length; pageIndex += 1) {
      if (docType === 'bank_statement') {
        if (pageIndex === 0) bankPdfSourceNames.push(sourceFileNames[sourceIndex]);
        const pageSize = pageSizeOf(sourcePdf, pageIndex);
        const pageResult = matchBankStatementPage(pageTexts[pageIndex], indexes.bankIndex, {
          pageIndex,
          pageWidth: pageSize.width || 595,
          pageHeight: pageSize.height || 842,
        });

        for (const tx of pageResult.transactions) {
          const matchedEmp = tx.matchedEmployee || null;
          const empLocId = matchedEmp?.locationId ? String(matchedEmp.locationId) : '';
          const locDoc = empLocId ? locationMap.get(empLocId) : null;
          bankTransactionsToSave.push({
            month,
            sourceFileName: String(sourceFileNames[sourceIndex] || '').slice(0, 250),
            pageNumber: pageIndex + 1,
            rowIndex: tx.rowIndex,
            txnNo: String(tx.parsed?.txnNo || '').slice(0, 40),
            transactionType: String(tx.parsed?.transactionType || 'OTHER').slice(0, 40),
            transactionReference: String(tx.parsed?.transactionReference || '').slice(0, 80),
            debitCredit: String(tx.parsed?.debitCredit || '').slice(0, 8),
            extractionConfidence: Number(tx.parsed?.extractionConfidence) || 0,
            chequeNo: String(tx.parsed?.chequeNo || '-').slice(0, 40),
            balance: String(tx.parsed?.balance || '').slice(0, 60),
            cleanDescription: String(tx.parsed?.cleanDescription || '').slice(0, 2000),
            transactionDate: String(tx.parsed?.transactionDate || '').slice(0, 40),
            particulars: String(tx.rawText || '').slice(0, 4000),
            beneficiaryName: String(tx.parsed?.beneficiary || '').slice(0, 200),
            accountNumber: String(tx.matchedAccountNumber || tx.parsed?.accountNumber || '').slice(0, 40),
            ifsc: String(tx.matchedIFSC || tx.parsed?.ifsc || '').slice(0, 20),
            maskedAccountLast4: String(tx.parsed?.maskedAccountLast4 || '').slice(0, 8),
            amount: Number(tx.parsed?.amount) || 0,
            status: tx.status,
            matchingLevel: tx.matchingLevel,
            matchingMethod: String(tx.matchingMethod || 'UNMATCHED').slice(0, 80),
            confidenceScore: Number(tx.confidenceScore) || 0,
            matchingReasons: Array.isArray(tx.matchingReasons) ? tx.matchingReasons.slice(0, 10) : [],
            reviewStatus: String(tx.reviewStatus || '').slice(0, 40),
            matchedEmployeeId: matchedEmp?._id || null,
            matchedEmployeeName: String(matchedEmp?.name || '').slice(0, 120),
            organizationId: matchedEmp?.organizationId || null,
            locationId: matchedEmp?.locationId || null,
            locationName: String(locDoc?.name || locDoc?.workName || '').slice(0, 200),
            uploadedBy: uploadedBy || null,
            expiresAt,
          });
        }

        bankMatchSummary.exactMatchCount += pageResult.exactMatches.length;
        bankMatchSummary.reviewRequiredCount += pageResult.reviewRequired.length;
        bankMatchSummary.unmatchedCount += pageResult.unmatched.length;
        bankMatchSummary.nonEmployeeCount += pageResult.nonEmployee.length;
        for (const tx of pageResult.reviewRequired) {
          bankMatchSummary.reviewRequiredTransactions.push({
            sourceFileName: sourceFileNames[sourceIndex],
            pageNumber: pageIndex + 1,
            rowIndex: tx.rowIndex,
            rawText: tx.rawText,
            status: tx.status,
            matchingLevel: tx.matchingLevel,
            matchingMethod: tx.matchingMethod,
            confidenceScore: tx.confidenceScore,
            matchingReasons: tx.matchingReasons,
            reviewStatus: tx.reviewStatus,
            candidateEmployeeIds: tx.candidateEmployeeIds,
          });
        }

        if (!pageResult.exactMatches.length) continue;
        matchedPages += 1;

        // Group ONLY EXACT_MATCH employees and their exact full-row bounding boxes by location.
        const locationGroups = new Map();
        for (const tx of pageResult.exactMatches) {
          const employee = tx.matchedEmployee;
          if (!employee?.locationId) continue;
          const locationKey = String(employee.locationId);
          if (!locationGroups.has(locationKey)) {
            locationGroups.set(locationKey, { employees: new Map(), highlightRects: [] });
          }
          const group = locationGroups.get(locationKey);
          group.employees.set(String(employee._id), employee);
          if (tx.bbox) group.highlightRects.push(tx.bbox);
        }

        for (const [locationKey, group] of locationGroups.entries()) {
          const locationEmployees = [...group.employees.values()];
          if (!locationEmployees.length) continue;
          if (!byLocation.has(locationKey)) {
            byLocation.set(locationKey, {
              organizationId: locationEmployees[0].organizationId,
              locationId: locationEmployees[0].locationId,
              pageRefs: [],
              employees: new Map(),
            });
          }
          const bucket = byLocation.get(locationKey);
          bucket.pageRefs.push({
            sourceIndex,
            pageIndex,
            employees: locationEmployees,
            highlightRects: group.highlightRects,
          });
          for (const employee of locationEmployees) {
            bucket.employees.set(String(employee._id), employee);
          }
        }
        continue;
      }

      const matches = findMatchesInPage(docType, pageTexts[pageIndex], indexes);
      if (!matches.size) continue;
      matchedPages += 1;
      const matchKeysByEmployee = matches.matchKeysByEmployee instanceof Map
        ? matches.matchKeysByEmployee
        : new Map();

      // Keep each location's own employees only — never attach another location's people.
      const locationGroups = new Map();
      for (const employee of matches.values()) {
        if (!employee.locationId) continue;
        const locationKey = String(employee.locationId);
        if (!locationGroups.has(locationKey)) locationGroups.set(locationKey, []);
        locationGroups.get(locationKey).push(employee);
      }

      for (const [locationKey, locationEmployees] of locationGroups.entries()) {
        if (!byLocation.has(locationKey)) {
          byLocation.set(locationKey, {
            organizationId: locationEmployees[0].organizationId,
            locationId: locationEmployees[0].locationId,
            pageRefs: [],
            employees: new Map(),
          });
        }
        const bucket = byLocation.get(locationKey);
        const locationMatchKeys = [...new Set(
          locationEmployees.flatMap((employee) => (
            [...(matchKeysByEmployee.get(String(employee._id)) || [])]
          )),
        )];
        bucket.pageRefs.push({
          sourceIndex,
          pageIndex,
          employees: locationEmployees,
          matchKeys: locationMatchKeys,
        });
        for (const employee of locationEmployees) {
          bucket.employees.set(String(employee._id), employee);
        }
      }
    }
  }

  // Persist extracted bank statement rows into MongoDB table for viewing & cloned location PDF generation.
  if (docType === 'bank_statement' && bankPdfSourceNames.length > 0) {
    if (replaceLocationDocs) {
      await BankStatementTransaction.deleteMany({ month });
    } else {
      await BankStatementTransaction.deleteMany({
        month,
        sourceFileName: { $in: bankPdfSourceNames },
      });
    }
    if (bankTransactionsToSave.length > 0) {
      // Validate so every Bank Data row always carries the same 5-month expiresAt as PDFs.
      await BankStatementTransaction.insertMany(bankTransactionsToSave, { ordered: false });
    }
  }

  const results = [];
  const locationEntries = [...byLocation.entries()];
  const CONCURRENCY = 5;

  // For bank_statement, Get All Documents uses the fast on-demand Cloned Bank Statement PDF
  // built from BankStatementTransaction DB rows + source Page 1 — no need to render & upload
  // heavy per-location rasterized split PDFs during upload.
  const shouldBuildLocationSplits = docType !== 'bank_statement';

  async function processLocationEntry([locationKey, bucket]) {
    const uniqueRefs = [];
    const seen = new Set();
    for (const ref of bucket.pageRefs) {
      const key = `${ref.sourceIndex}:${ref.pageIndex}`;
      if (seen.has(key)) {
        const existingRef = uniqueRefs.find((item) => `${item.sourceIndex}:${item.pageIndex}` === key);
        if (existingRef) {
          const byId = new Map(existingRef.employees.map((employee) => [String(employee._id), employee]));
          for (const employee of ref.employees || []) byId.set(String(employee._id), employee);
          existingRef.employees = [...byId.values()];
          if (Array.isArray(ref.matchKeys) && ref.matchKeys.length) {
            existingRef.matchKeys = [...new Set([
              ...(existingRef.matchKeys || []),
              ...ref.matchKeys,
            ])];
          }
          if (Array.isArray(ref.highlightRects)) {
            existingRef.highlightRects = [
              ...(existingRef.highlightRects || []),
              ...ref.highlightRects,
            ];
          }
        }
        continue;
      }
      seen.add(key);
      uniqueRefs.push({
        sourceIndex: ref.sourceIndex,
        pageIndex: ref.pageIndex,
        employees: [...(ref.employees || [])],
        ...(Array.isArray(ref.matchKeys) && ref.matchKeys.length ? { matchKeys: [...ref.matchKeys] } : {}),
        ...(Array.isArray(ref.highlightRects) ? { highlightRects: [...ref.highlightRects] } : {}),
      });
    }

    // Bank statement packs always start with source page 1 (bank header / account details).
    // Preserve ONLY exact highlightRects that actually matched on page 0 (never highlight unmatched rows).
    if (docType === 'bank_statement') {
      const sourcesUsed = new Set(uniqueRefs.map((ref) => ref.sourceIndex));
      for (const sourceIndex of sourcesUsed) {
        if (!sourceBuffers[sourceIndex]?.length) continue;
        const headerKey = `${sourceIndex}:0`;
        if (seen.has(headerKey)) {
          const existing = uniqueRefs.find((item) => `${item.sourceIndex}:${item.pageIndex}` === headerKey);
          if (existing) {
            existing.forceInclude = true;
          }
          continue;
        }
        seen.add(headerKey);
        uniqueRefs.push({
          sourceIndex,
          pageIndex: 0,
          employees: [],
          highlightRects: [],
          forceInclude: true,
        });
      }
    }

    uniqueRefs.sort((a, b) => (a.sourceIndex - b.sourceIndex) || (a.pageIndex - b.pageIndex));

    const built = await buildLocationPdf(sourceDocs, sourcePages, sourceBuffers, uniqueRefs, {
      password,
      docType,
      bankIndex: indexes.bankIndex,
    });
    if (!built?.buffer?.length) return;

    const slicedBuffer = built.buffer;
    const pageNumbers = built.pageNumbers;
    const location = locationMap.get(locationKey);
    const matchedEmployeeIds = [...bucket.employees.keys()];
    const label = location?.name || location?.workName || 'location';
    const fileName = `${docType}-${month}-${String(label).replace(/[^a-z0-9]+/gi, '-').slice(0, 40)}.pdf`;

    const existing = replaceLocationDocs
      ? null
      : await LocationStatutoryDocument.findOne({
        organizationId: bucket.organizationId,
        locationId: bucket.locationId,
        month,
        docType,
      }).select('+file cloudinaryPublicId cloudinaryUrl pageCount pageNumbers matchedEmployeeIds sourceFileNames');

    const existingBuffer = existing ? await loadExistingLocationBuffer(existing) : null;
    const pdfBuffer = existingBuffer
      ? await mergePdfBuffers(existingBuffer, slicedBuffer)
      : slicedBuffer;
    const mergedPageCount = existingBuffer
      ? (existing.pageCount || 0) + built.pageCount
      : built.pageCount;
    const mergedPageNumbers = uniqueSorted([
      ...(existing?.pageNumbers || []),
      ...pageNumbers,
    ]);
    const mergedEmployeeIds = [...new Set([
      ...((existing?.matchedEmployeeIds || []).map((id) => String(id))),
      ...matchedEmployeeIds,
    ])];
    const mergedSourceNames = [...new Set([
      ...(existing?.sourceFileNames || []),
      ...sourceFileNames,
    ])];

    const stored = await storeStatutoryBuffer(pdfBuffer, {
      publicId: statutoryPublicId({ docType, month, locationId: locationKey }),
      fileName,
      mimeType: 'application/pdf',
    });

    if (existing?.cloudinaryPublicId && existing.cloudinaryPublicId !== stored.cloudinaryPublicId) {
      await deleteStatutoryPdf(existing.cloudinaryPublicId);
    }

    const document = await LocationStatutoryDocument.findOneAndUpdate(
      {
        organizationId: bucket.organizationId,
        locationId: bucket.locationId,
        month,
        docType,
      },
      {
        $set: {
          fileName,
          mimeType: 'application/pdf',
          size: stored.size,
          file: stored.file,
          cloudinaryPublicId: stored.cloudinaryPublicId,
          cloudinaryUrl: stored.cloudinaryUrl,
          expiresAt,
          pageCount: mergedPageCount,
          pageNumbers: mergedPageNumbers,
          matchedEmployeeIds: mergedEmployeeIds,
          matchedEmployeeCount: mergedEmployeeIds.length,
          sourceFileNames: mergedSourceNames,
          uploadedBy,
        },
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    ).select('-file');

    results.push({
      id: String(document._id),
      organizationId: String(bucket.organizationId),
      locationId: locationKey,
      locationName: location?.name || location?.workName || 'Unknown location',
      locationOpNumber: location?.opNumber || '',
      month,
      docType,
      pageCount: mergedPageCount,
      pageNumbers: mergedPageNumbers,
      matchedEmployeeCount: mergedEmployeeIds.length,
      fileName,
      size: stored.size,
      sourceFileNames: mergedSourceNames,
      expiresAt: document.expiresAt,
      updatedAt: document.updatedAt,
    });
  }

  if (shouldBuildLocationSplits) {
    for (let i = 0; i < locationEntries.length; i += CONCURRENCY) {
      await Promise.all(locationEntries.slice(i, i + CONCURRENCY).map(processLocationEntry));
    }
  }

  results.sort((a, b) => a.locationName.localeCompare(b.locationName));

  const matchedEmployeeCount = shouldBuildLocationSplits
    ? results.reduce((sum, row) => sum + row.matchedEmployeeCount, 0)
    : locationEntries.reduce((sum, [, bucket]) => sum + bucket.employees.size, 0);
  const resolvedLocationCount = shouldBuildLocationSplits ? results.length : locationEntries.length;
  if (persistSources) {
    await appendSourceUploads({
      month,
      docType,
      files,
      uploadedBy,
      expiresAt,
      stats: {
        pageCounts,
        statementHeaders,
        locationCount: resolvedLocationCount,
        matchedEmployeeCount,
        matchedPages,
      },
    });
  } else {
    const firstHeader = statementHeaders.find((h) => h && Object.values(h).some(Boolean)) || null;
    await StatutorySourceUpload.updateMany(
      { month, docType },
      {
        $set: {
          locationCount: resolvedLocationCount,
          matchedEmployeeCount,
          matchedPages,
          expiresAt,
          ...(firstHeader ? { statementHeader: firstHeader } : {}),
        },
      },
    );
  }

  const sources = (await StatutorySourceUpload.find({
    month,
    docType,
    ...notExpiredFilter(),
  }).select('-file').sort({ createdAt: -1 }).lean()).map(mapSourceRow);

  if (!employees.length && pdfFileCount > 0) {
    return {
      docType,
      month,
      sourceFileNames,
      totalPages,
      matchedPages: 0,
      locationCount: 0,
      employeeCount: 0,
      retentionMonths: RETENTION_MONTHS,
      expiresAt,
      warning: 'Files uploaded to Cloudinary. No active employees are assigned to locations yet — so no location pages were split.',
      sources,
      locations: [],
    };
  }

  if (!resolvedLocationCount) {
    return {
      docType,
      month,
      sourceFileNames,
      totalPages,
      matchedPages: 0,
      locationCount: 0,
      employeeCount: 0,
      retentionMonths: RETENTION_MONTHS,
      expiresAt,
      warning: pdfFileCount
        ? 'Files uploaded to Cloudinary. No location employees were found in the PDF(s). Check UAN, ESIC, or bank account numbers.'
        : 'Files uploaded to Cloudinary. Excel/CSV/image files are stored for the month; PDF is needed to split location pages.',
      ...(bankMatchSummary ? { matchingSummary: bankMatchSummary } : {}),
      sources,
      locations: [],
    };
  }

  return {
    docType,
    month,
    sourceFileNames,
    totalPages,
    matchedPages,
    locationCount: resolvedLocationCount,
    employeeCount: matchedEmployeeCount,
    retentionMonths: RETENTION_MONTHS,
    expiresAt,
    ...(bankMatchSummary ? { matchingSummary: bankMatchSummary } : {}),
    sources,
    locations: results,
  };
}

function mapLocationRow(row, locationMap) {
  const location = locationMap.get(String(row.locationId));
  return {
    id: String(row._id),
    organizationId: String(row.organizationId),
    locationId: String(row.locationId),
    locationName: location?.name || location?.workName || 'Unknown location',
    locationOpNumber: location?.opNumber || '',
    month: row.month,
    docType: row.docType,
    pageCount: row.pageCount,
    pageNumbers: row.pageNumbers || [],
    matchedEmployeeCount: row.matchedEmployeeCount || 0,
    fileName: row.fileName,
    size: row.size,
    sourceFileNames: row.sourceFileNames || [],
    expiresAt: row.expiresAt,
    updatedAt: row.updatedAt,
  };
}

async function listStatutoryDocuments({ month, docType, organizationId, locationId } = {}) {
  await purgeExpiredStatutoryDocuments().catch(() => null);

  const filter = { ...notExpiredFilter() };
  if (month) filter.month = month;
  if (docType) filter.docType = docType;
  if (organizationId) filter.organizationId = organizationId;
  if (locationId) filter.locationId = locationId;

  const sourceFilter = { ...notExpiredFilter() };
  if (month) sourceFilter.month = month;
  if (docType) sourceFilter.docType = docType;

  const [rows, sources] = await Promise.all([
    LocationStatutoryDocument.find(filter).select('-file').sort({ updatedAt: -1 }).lean(),
    StatutorySourceUpload.find(sourceFilter).select('-file').sort({ createdAt: -1 }).lean(),
  ]);

  const locationIds = [...new Set(rows.map((row) => String(row.locationId)))];
  const locations = locationIds.length
    ? await Location.find({ _id: { $in: locationIds } }).select('_id name workName opNumber').lean()
    : [];
  const locationMap = new Map(locations.map((location) => [String(location._id), location]));

  const payload = {
    documents: rows.map((row) => mapLocationRow(row, locationMap)),
    sources: sources.map(mapSourceRow),
  };
  if (month && organizationId && locationId) {
    payload.esicTransactionMatch = await getEsicTransactionMatchSummary({ organizationId, locationId, month });
  }
  return payload;
}

const BANK_TX_PAGE_SIZE = 10;
const BANK_TX_MAX_PAGE_SIZE = 100;

/** Cast id strings for aggregation $match (Mongoose find() casts; aggregate does not). */
function asObjectId(value) {
  if (!value) return null;
  if (value instanceof mongoose.Types.ObjectId) return value;
  if (mongoose.isValidObjectId(value)) return new mongoose.Types.ObjectId(String(value));
  return null;
}

function bankStatementScopeFilter({ month, locationId, organizationId } = {}) {
  const parts = [notExpiredFilter()];
  if (month) parts.push({ month });
  const locationObjectId = asObjectId(locationId);
  if (locationObjectId) parts.push({ locationId: locationObjectId });
  const organizationObjectId = asObjectId(organizationId);
  if (organizationObjectId) parts.push({ organizationId: organizationObjectId });
  return parts.length === 1 ? parts[0] : { $and: parts };
}

function bankStatementListFilter({ month, status, locationId, organizationId, search } = {}) {
  const parts = [notExpiredFilter()];
  if (month) parts.push({ month });
  if (status && status !== 'ALL') parts.push({ status });
  const locationObjectId = asObjectId(locationId);
  if (locationObjectId) parts.push({ locationId: locationObjectId });
  const organizationObjectId = asObjectId(organizationId);
  if (organizationObjectId) parts.push({ organizationId: organizationObjectId });
  if (search && String(search).trim()) {
    const escaped = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'i');
    parts.push({
      $or: [
        { matchedEmployeeName: regex },
        { beneficiaryName: regex },
        { accountNumber: regex },
        { ifsc: regex },
        { locationName: regex },
        { particulars: regex },
      ],
    });
  }
  return parts.length === 1 ? parts[0] : { $and: parts };
}

function publicBankStatementTransaction(row) {
  return {
    id: String(row._id),
    month: row.month,
    sourceFileName: row.sourceFileName || '',
    pageNumber: row.pageNumber || 1,
    rowIndex: row.rowIndex || 0,
    txnNo: row.txnNo || '',
    transactionType: row.transactionType || 'OTHER',
    transactionReference: row.transactionReference || '',
    debitCredit: row.debitCredit || '',
    extractionConfidence: Number(row.extractionConfidence) || 0,
    transactionDate: row.transactionDate || '',
    particulars: row.particulars || '',
    beneficiaryName: row.beneficiaryName || '',
    accountNumber: row.accountNumber || '',
    ifsc: row.ifsc || '',
    maskedAccountLast4: row.maskedAccountLast4 || '',
    amount: Number(row.amount) || 0,
    status: row.status,
    matchingLevel: row.matchingLevel || 6,
    matchingMethod: row.matchingMethod || 'UNMATCHED',
    confidenceScore: row.confidenceScore || 0,
    matchingReasons: row.matchingReasons || [],
    reviewStatus: row.reviewStatus || '',
    matchedEmployeeId: row.matchedEmployeeId ? String(row.matchedEmployeeId) : null,
    matchedEmployeeName: row.matchedEmployeeName || '',
    organizationId: row.organizationId ? String(row.organizationId) : null,
    locationId: row.locationId ? String(row.locationId) : null,
    locationName: row.locationName || '',
    createdAt: row.createdAt,
  };
}

async function listBankStatementTransactions({
  month,
  status,
  locationId,
  organizationId,
  search,
  page,
  limit,
} = {}) {
  // Promote unique name/account REVIEW rows so Get All Documents readiness includes them.
  if (month && locationId) {
    try {
      const { promoteUniqueMatchesForLocation } = require('./bankStatementClonePdfService');
      await promoteUniqueMatchesForLocation({ month, locationId, organizationId });
    } catch (error) {
      console.warn('Bank statement unique-match promote skipped:', error.message || error);
    }
  }

  const scopeFilter = bankStatementScopeFilter({ month, locationId, organizationId });
  const listFilter = bankStatementListFilter({ month, status, locationId, organizationId, search });

  const pageSize = Math.min(
    Math.max(1, Number(limit) || BANK_TX_PAGE_SIZE),
    BANK_TX_MAX_PAGE_SIZE,
  );
  const requestedPage = Math.max(1, Number(page) || 1);

  const [statusCounts, amountAgg, total, rows] = await Promise.all([
    BankStatementTransaction.aggregate([
      { $match: scopeFilter },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    BankStatementTransaction.aggregate([
      { $match: { $and: [scopeFilter, { status: 'EXACT_MATCH' }] } },
      { $group: { _id: null, totalAmount: { $sum: '$amount' } } },
    ]),
    BankStatementTransaction.countDocuments(listFilter),
    BankStatementTransaction.find(listFilter)
      .sort({ pageNumber: 1, rowIndex: 1, createdAt: 1 })
      .skip((requestedPage - 1) * pageSize)
      .limit(pageSize)
      .lean(),
  ]);

  // If the requested page is past the end (filters changed), clamp and re-fetch.
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(requestedPage, totalPages);
  let pageRows = rows;
  if (currentPage !== requestedPage) {
    pageRows = await BankStatementTransaction.find(listFilter)
      .sort({ pageNumber: 1, rowIndex: 1, createdAt: 1 })
      .skip((currentPage - 1) * pageSize)
      .limit(pageSize)
      .lean();
  }

  const summary = {
    total: 0,
    exactMatch: 0,
    reviewRequired: 0,
    unmatched: 0,
    nonEmployee: 0,
    beneficiaryExtracted: 0,
    missingNames: 0,
    missingAccounts: 0,
    totalAmount: Number(amountAgg[0]?.totalAmount) || 0,
  };
  for (const { _id: rowStatus, count } of statusCounts) {
    summary.total += count;
    if (rowStatus === 'EXACT_MATCH') summary.exactMatch = count;
    else if (rowStatus === 'REVIEW_REQUIRED') summary.reviewRequired = count;
    else if (rowStatus === 'NON_EMPLOYEE_TRANSACTION') summary.nonEmployee = count;
    else summary.unmatched += count;
  }

  return {
    transactions: pageRows.map(publicBankStatementTransaction),
    summary,
    pagination: {
      page: currentPage,
      limit: pageSize,
      total,
      totalPages,
    },
  };
}

async function resolveDocumentBuffer(document) {
  if (document.file?.length) return document.file;
  if (document.cloudinaryPublicId) {
    const signedUrl = getSignedStatutoryDownloadUrl(
      document.cloudinaryPublicId,
      document.cloudinaryResourceType || 'raw',
    );
    if (signedUrl) {
      try {
        return await fetchUrlBuffer(signedUrl);
      } catch {
        // Fall through to direct URL if signed fetch fails.
      }
    }
  }
  if (document.cloudinaryUrl) return fetchUrlBuffer(document.cloudinaryUrl);
  throw httpError(404, 'No statutory document file found.');
}

async function getStatutoryDocumentFile({ organizationId, locationId, month, docType }) {
  if (!DOC_TYPES.includes(docType)) {
    throw httpError(400, `Document type must be ${DOC_TYPE_LABEL}.`);
  }

  if (ESIC_TRANSACTION_DOC_TYPES.includes(docType)) {
    return getMatchedEsicTransactionDocumentFile({ organizationId, locationId, month });
  }

  if (GLOBAL_DOC_TYPES.includes(docType)) {
    return getGlobalStatutoryDocumentFile({ month, docType });
  }

  const document = await LocationStatutoryDocument.findOne({
    organizationId,
    locationId,
    month,
    docType,
    ...notExpiredFilter(),
  }).select('+file');

  if (!document) {
    throw httpError(404, 'No statutory document found for this location and month.');
  }

  return {
    mimeType: document.mimeType || 'application/pdf',
    fileName: document.fileName || `${document.docType}.pdf`,
    file: await resolveDocumentBuffer(document),
  };
}

async function getStatutorySourceFile(sourceId) {
  const document = await StatutorySourceUpload.findOne({
    _id: sourceId,
    ...notExpiredFilter(),
  }).select('+file');
  if (!document) throw httpError(404, 'No uploaded file found for this month.');
  return {
    mimeType: document.mimeType || 'application/pdf',
    fileName: document.fileName || `${document.docType}.pdf`,
    file: await resolveDocumentBuffer(document),
  };
}

async function deleteStatutorySource(sourceId) {
  const document = await StatutorySourceUpload.findById(sourceId)
    .select('+file month docType cloudinaryPublicId cloudinaryUrl cloudinaryResourceType fileName');
  if (!document) throw httpError(404, 'Uploaded file not found.');
  await deleteStoredPdf(document);
  await StatutorySourceUpload.deleteOne({ _id: document._id });

  let deletedTransactions = 0;
  if (document.docType === 'bank_statement' && document.month) {
    const remainingSources = await StatutorySourceUpload.countDocuments({
      month: document.month,
      docType: 'bank_statement',
    });

    if (remainingSources === 0) {
      const txResult = await BankStatementTransaction.deleteMany({ month: document.month });
      deletedTransactions = txResult.deletedCount || 0;

      const locDocs = await LocationStatutoryDocument.find({
        month: document.month,
        docType: 'bank_statement',
      }).select('_id cloudinaryPublicId cloudinaryResourceType');
      await Promise.all(
        locDocs.map((locDoc) => deleteStoredPdf(locDoc).catch(() => null)),
      );
      if (locDocs.length) {
        await LocationStatutoryDocument.deleteMany({
          _id: { $in: locDocs.map((d) => d._id) },
        });
      }
    } else if (document.fileName) {
      const txResult = await BankStatementTransaction.deleteMany({
        month: document.month,
        sourceFileName: document.fileName,
      });
      deletedTransactions = txResult.deletedCount || 0;
    }
  }

  return {
    id: String(document._id),
    fileName: document.fileName || '',
    deletedTransactions,
    deleted: true,
  };
}

/**
 * Delete statutory PDFs + Bank Data rows older than RETENTION_MONTHS.
 * Bank Data follows the same clock as uploaded bank statement PDFs (expiresAt from upload).
 * Legacy rows without expiresAt are removed from createdAt + 5 months.
 */
async function purgeExpiredStatutoryDocuments() {
  const now = new Date();
  const retentionCutoff = addMonths(now, -RETENTION_MONTHS);
  const expiredLocations = await LocationStatutoryDocument.find({ expiresAt: { $lte: now } })
    .select('_id cloudinaryPublicId cloudinaryResourceType month docType');
  const expiredSources = await StatutorySourceUpload.find({ expiresAt: { $lte: now } })
    .select('_id cloudinaryPublicId cloudinaryResourceType month docType fileName');

  let deleted = 0;
  const expiredBankMonths = new Set();

  for (const document of expiredLocations) {
    await deleteStoredPdf(document);
    await LocationStatutoryDocument.deleteOne({ _id: document._id });
    deleted += 1;
    if (document.docType === 'bank_statement' && document.month) {
      expiredBankMonths.add(document.month);
    }
  }
  for (const document of expiredSources) {
    await deleteStoredPdf(document);
    await StatutorySourceUpload.deleteOne({ _id: document._id });
    deleted += 1;
    if (document.docType === 'bank_statement' && document.month) {
      expiredBankMonths.add(document.month);
    }
  }

  // Primary: rows whose expiresAt has passed (same 5-month timer as PDF uploads).
  // Legacy: rows missing expiresAt that are older than retention from createdAt.
  const bankTxResult = await BankStatementTransaction.deleteMany({
    $or: [
      { expiresAt: { $lte: now } },
      {
        $and: [
          { $or: [{ expiresAt: null }, { expiresAt: { $exists: false } }] },
          { createdAt: { $lte: retentionCutoff } },
        ],
      },
    ],
  });
  let deletedBankTransactions = bankTxResult.deletedCount || 0;

  // Cascade: if a month no longer has any live bank statement source, drop leftover Bank Data.
  for (const month of expiredBankMonths) {
    const remainingSources = await StatutorySourceUpload.countDocuments({
      month,
      docType: 'bank_statement',
      ...notExpiredFilter(now),
    });
    if (remainingSources > 0) continue;
    const cascade = await BankStatementTransaction.deleteMany({ month });
    deletedBankTransactions += cascade.deletedCount || 0;
  }

  return { deleted, deletedBankTransactions };
}

function startStatutoryDocumentCleanup({ intervalMs = 60 * 60 * 1000 } = {}) {
  const run = () => {
    purgeExpiredStatutoryDocuments()
      .then((result) => {
        if (result.deleted > 0 || result.deletedBankTransactions > 0) {
          console.log(
            `Purged ${result.deleted} expired statutory PDF(s) and ${result.deletedBankTransactions || 0} bank data row(s).`,
          );
        }
      })
      .catch((error) => {
        console.warn('Statutory PDF cleanup failed:', error.message || error);
      });
  };
  run();
  return setInterval(run, intervalMs);
}

/** Re-split already uploaded source PDFs for a month (no duplicate source rows). */
async function reprocessStatutoryDocuments({ month, docType, password = '', uploadedBy } = {}) {
  if (!DOC_TYPES.includes(docType)) {
    throw httpError(400, `Document type must be ${DOC_TYPE_LABEL}.`);
  }
  if (GLOBAL_DOC_TYPES.includes(docType)) {
    throw httpError(400, 'Global documents do not need reprocessing — upload replaces or adds month files.');
  }
  if (!/^\d{4}-\d{2}$/.test(month)) {
    throw httpError(400, 'Choose a valid month (YYYY-MM).');
  }

  const sources = await StatutorySourceUpload.find({ month, docType, ...notExpiredFilter() })
    .select('+file fileName mimeType')
    .sort({ createdAt: 1 });
  if (!sources.length) throw httpError(404, 'No uploaded files found for this month.');

  const files = sources
    .map((source) => ({
      buffer: source.file,
      originalname: source.fileName || `${docType}.pdf`,
      mimetype: source.mimeType || 'application/pdf',
    }))
    .filter((file) => file.buffer?.length);

  if (!files.length) throw httpError(404, 'Uploaded files have no stored PDF data to reprocess.');

  return distributeStatutoryDocuments({
    docType,
    month,
    files,
    password,
    uploadedBy,
    persistSources: false,
    replaceLocationDocs: true,
  });
}

async function uploadLocationEInvoice({ organizationId, locationId, month, file, uploadedBy } = {}) {
  if (!mongoose.isValidObjectId(organizationId) || !mongoose.isValidObjectId(locationId)) {
    throw httpError(400, 'Select a valid organization and location.');
  }
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) {
    throw httpError(400, 'Choose a valid month (YYYY-MM).');
  }
  if (!file?.buffer?.length) {
    throw httpError(400, 'Upload an E-Invoice file.');
  }

  const location = await Location.findOne({ _id: locationId, organizationId })
    .select('_id name workName opNumber')
    .lean();
  if (!location) {
    throw httpError(404, 'Location not found for this organization.');
  }

  const fileName = String(file.originalname || 'e-invoice.pdf').trim().slice(0, 255) || 'e-invoice.pdf';
  const mimeType = contentTypeForUpload(fileName, file.mimetype);
  let pageCount = 1;
  if (isPdfUpload(file)) {
    try {
      const pdfDoc = await PDFDocument.load(file.buffer, { ignoreEncryption: true });
      pageCount = pdfDoc.getPageCount() || 1;
    } catch {
      pageCount = 1;
    }
  }

  const existing = await LocationStatutoryDocument.findOne({
    organizationId,
    locationId,
    month,
    docType: 'e_invoice',
  }).select('_id cloudinaryPublicId cloudinaryResourceType');
  if (existing) await deleteStoredPdf(existing);

  const safeBase = fileName.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 60) || 'e-invoice';
  const stored = await storeStatutoryBuffer(file.buffer, {
    publicId: `${STATUTORY_FOLDER}/e-invoice/${organizationId}/${locationId}/${month}_${Date.now()}_${safeBase}`,
    fileName,
    mimeType,
  });

  const expiresAt = addMonths(new Date(), RETENTION_MONTHS);
  const saved = await LocationStatutoryDocument.findOneAndUpdate(
    { organizationId, locationId, month, docType: 'e_invoice' },
    {
      $set: {
        fileName,
        mimeType,
        size: stored.size,
        file: stored.file,
        cloudinaryPublicId: stored.cloudinaryPublicId,
        cloudinaryUrl: stored.cloudinaryUrl,
        expiresAt,
        pageCount,
        pageNumbers: Array.from({ length: pageCount }, (_, index) => index + 1),
        matchedEmployeeIds: [],
        matchedEmployeeCount: 0,
        sourceFileNames: [fileName],
        uploadedBy,
      },
    },
    { returnDocument: 'after', upsert: true, runValidators: true, setDefaultsOnInsert: true },
  ).select('-file').lean();

  const locationMap = new Map([[String(location._id), location]]);
  return mapLocationRow(saved, locationMap);
}

async function deleteLocationEInvoice({ organizationId, locationId, month } = {}) {
  if (!mongoose.isValidObjectId(organizationId) || !mongoose.isValidObjectId(locationId)) {
    throw httpError(400, 'Select a valid organization and location.');
  }
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) {
    throw httpError(400, 'Choose a valid month (YYYY-MM).');
  }

  const existing = await LocationStatutoryDocument.findOne({
    organizationId,
    locationId,
    month,
    docType: 'e_invoice',
  }).select('_id fileName cloudinaryPublicId cloudinaryResourceType');
  if (!existing) throw httpError(404, 'No E-Invoice found for this location and month.');

  await deleteStoredPdf(existing);
  await LocationStatutoryDocument.deleteOne({ _id: existing._id });
  return { id: String(existing._id), fileName: existing.fileName || '', deleted: true };
}

module.exports = {
  DOC_TYPES,
  GLOBAL_DOC_TYPES,
  ESIC_TRANSACTION_DOC_TYPES,
  RETENTION_MONTHS,
  distributeStatutoryDocuments,
  reprocessStatutoryDocuments,
  uploadLocationEInvoice,
  deleteLocationEInvoice,
  listStatutoryDocuments,
  listBankStatementTransactions,
  getStatutoryDocumentFile,
  getStatutorySourceFile,
  deleteStatutorySource,
  purgeExpiredStatutoryDocuments,
  startStatutoryDocumentCleanup,
  // Exported for focused matching tests / diagnostics.
  findMatchesInPage,
  parseEsicMemberRows,
  buildEmployeeIndexes,
  namesLooselyMatch,
  isActivePaidEsicStatus,
  resolveBankNeftEmployee,
  resolveEsicRowEmployee,
  resolveEcrRowEmployee,
  parseEcrMemberRows,
  neftBeneficiaryMatchesEmployee,
  accountMatchScore,
  esicNumberMatchScore,
  highlightRectsForEsic,
  employeeAccountMatches,
  employeeEsicMatches,
  loadMonthlyWageIndex,
  firstNameMatchesBeneficiary,
  highlightRectsForEmployees,
  extractPageTexts,
  loadSourcePdf,
  buildLocationPdf,
  extractEsicEmployerCodes,
  extractEsicEmployerCodeCandidates,
  matchedLocationEmployerCodes,
  getLocationEsicEmployerCodes,
  getEsicTransactionMatchSummary,
  getMatchedEsicTransactionDocumentFile,
};
