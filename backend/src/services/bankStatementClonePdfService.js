const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const BankStatementTransaction = require('../models/BankStatementTransaction');
const StatutorySourceUpload = require('../models/StatutorySourceUpload');
const Location = require('../models/Location');
const { httpError } = require('../utils/httpError');
const { renderPdfPageImage } = require('../utils/pdfPageRender');
const {
  parseBankStatementHeader,
  parseBankTransactionText,
} = require('./bankStatementMatchingService');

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

/**
 * Exact 90° CW pixel remap for portrait-rotated PNB bank PDFs so Page 1 sits
 * cleanly on A4 landscape without interpolation blur.
 */
function rotateCanvas90Cw(sourceCanvas) {
  const width = sourceCanvas.width;
  const height = sourceCanvas.height;
  const src = sourceCanvas.getContext('2d').getImageData(0, 0, width, height).data;
  const rotated = createCanvas(height, width);
  const destImage = rotated.getContext('2d').createImageData(height, width);
  const dest = destImage.data;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const srcIndex = (y * width + x) * 4;
      const dx = height - 1 - y;
      const dy = x;
      const destIndex = (dy * height + dx) * 4;
      dest[destIndex] = src[srcIndex];
      dest[destIndex + 1] = src[srcIndex + 1];
      dest[destIndex + 2] = src[srcIndex + 2];
      dest[destIndex + 3] = src[srcIndex + 3];
    }
  }
  rotated.getContext('2d').putImageData(destImage, 0, 0);
  return rotated;
}

/**
 * Attach Page 1 of the uploaded bank statement PDF onto `doc`.
 * Uses vector copy when unencrypted, or lossless MuPDF raster on A4 landscape for encrypted bank PDFs.
 */
async function prependOriginalFirstPage(doc, sourceBuffer) {
  if (!sourceBuffer?.length) return false;

  // 1) Try direct vector copy first (fast, works for unencrypted PDFs)
  try {
    const srcDoc = await PDFDocument.load(sourceBuffer, { ignoreEncryption: false, updateMetadata: false });
    if (srcDoc.getPageCount() > 0) {
      const [copied] = await doc.copyPages(srcDoc, [0]);
      doc.addPage(copied);
      return true;
    }
  } catch (_) {
    // Encrypted PDF — fall through to MuPDF lossless render below.
  }

  // 2) Render Page 1 with MuPDF at high DPI and embed onto A4 landscape
  try {
    const rendered = await renderPdfPageImage(sourceBuffer, 0, {
      scale: 3,
      returnCanvas: true,
    });
    let sourceCanvas = rendered.canvas || null;
    if (!sourceCanvas && rendered.bytes) {
      const img = await loadImage(rendered.bytes);
      sourceCanvas = createCanvas(img.width, img.height);
      sourceCanvas.getContext('2d').drawImage(img, 0, 0);
    }
    if (!sourceCanvas) return false;

    // Rotate 90° CW if the rendered page is portrait (PNB statements are rotated 90°)
    const finalCanvas = sourceCanvas.height > sourceCanvas.width
      ? rotateCanvas90Cw(sourceCanvas)
      : sourceCanvas;
    const pngBytes = finalCanvas.toBuffer('image/png');
    const embedded = await doc.embedPng(pngBytes);
    const page = doc.addPage([PAGE_W, PAGE_H]);
    const margin = 14;
    const maxW = PAGE_W - margin * 2;
    const maxH = PAGE_H - margin * 2;
    const aspect = finalCanvas.width / (finalCanvas.height || 1);
    let drawW = maxW;
    let drawH = drawW / aspect;
    if (drawH > maxH) {
      drawH = maxH;
      drawW = drawH * aspect;
    }
    const x = margin + (maxW - drawW) / 2;
    const y = margin + (maxH - drawH) / 2;
    page.drawImage(embedded, { x, y, width: drawW, height: drawH });
    return true;
  } catch (error) {
    console.warn('Could not prepend original bank statement page 1:', error.message || error);
    return false;
  }
}

/**
 * Generate a cloned Bank Statement PDF matching the exact minimalist table layout
 * of the original statement: optional original Page 1 first, then pure white
 * black-bordered 8-column grid pages with "Page No X" footer.
 */
async function buildClonedBankStatementPdfBuffer({
  statementHeader = null,
  transactions = [],
  sourcePdfBuffer = null,
}) {
  const doc = await PDFDocument.create();
  const fontRegular = await doc.embedFont(StandardFonts.Helvetica);

  const prependedFirstPage = await prependOriginalFirstPage(doc, sourcePdfBuffer);
  const startPageOffset = prependedFirstPage ? 1 : 0;

  const black = rgb(0, 0, 0);
  const gridColor = rgb(0.15, 0.15, 0.15);

  const header = statementHeader || {};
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

  const addNewPage = () => {
    page = doc.addPage([PAGE_W, PAGE_H]);
    cursorY = PAGE_H - MARGIN_TOP;

    // Single title line at top — exact match to original PDF
    const titleW = fontRegular.widthOfTextAtSize(titleText, 10.5);
    page.drawText(titleText, {
      x: Math.max(MARGIN_X, (PAGE_W - titleW) / 2 - 40),
      y: cursorY - 10,
      size: 10.5,
      font: fontRegular,
      color: black,
    });
    cursorY -= 22;

    // Top border of the table
    page.drawLine({
      start: { x: MARGIN_X, y: cursorY },
      end: { x: PAGE_W - MARGIN_X, y: cursorY },
      thickness: 0.55,
      color: gridColor,
    });
  };

  addNewPage();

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
      addNewPage();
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

  // Footer: "Page No 2", "Page No 3", ... (skip Page 1 if it is the original uploaded PDF's Page 1)
  const totalPages = doc.getPageCount();
  for (let p = startPageOffset; p < totalPages; p += 1) {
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

/**
 * Load statementHeader + raw PDF buffer from the uploaded bank_statement source for this month.
 * If an older upload didn't have statementHeader cached yet, parse Page 1 once and cache it.
 */
async function resolveSourceForMonth(month) {
  const source = await StatutorySourceUpload.findOne({
    month,
    docType: 'bank_statement',
  })
    .sort({ createdAt: -1 })
    .select('+file statementHeader')
    .lean();

  if (!source) return { statementHeader: null, sourcePdfBuffer: null };
  const sourcePdfBuffer = source.file
    ? (Buffer.isBuffer(source.file) ? source.file : Buffer.from(source.file.buffer))
    : null;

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

  const [location, transactions, sourceInfo] = await Promise.all([
    Location.findById(locationId).select('_id name workName opNumber organizationId').lean(),
    BankStatementTransaction.find({
      month,
      locationId,
      ...(organizationId ? { organizationId } : {}),
      status: 'EXACT_MATCH',
      expiresAt: { $gt: new Date() },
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
  resolveSourceForMonth,
};
