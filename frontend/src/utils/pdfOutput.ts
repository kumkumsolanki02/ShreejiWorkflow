import { degrees, PDFDocument, type PDFPage } from 'pdf-lib';

type PdfDocument = InstanceType<typeof import('jspdf').jsPDF>;

export type PdfAction = 'download' | 'print' | 'blob';

const A4_PORTRAIT = { width: 595.28, height: 841.89 };
const A4_LANDSCAPE = { width: 841.89, height: 595.28 };

/**
 * Landscape A4 is drawn first, then each page is rotated onto portrait A4
 * so download/print (and merged packs) always fit a normal A4 sheet.
 */
export async function rotateLandscapeToPortraitA4(landscapeBlob: Blob): Promise<Blob> {
  const source = await PDFDocument.load(await landscapeBlob.arrayBuffer());
  const output = await PDFDocument.create();
  const embeddedPages = await output.embedPages(source.getPages());

  for (const embedded of embeddedPages) {
    const page = output.addPage([embedded.height, embedded.width]);
    page.drawPage(embedded, {
      x: page.getWidth(),
      y: 0,
      rotate: degrees(90),
    });
  }

  const bytes = await output.save();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy], { type: 'application/pdf' });
}

/**
 * Draw one source page onto an A4 sheet (portrait or landscape), scaled down
 * so challan / ECR / Letter-size uploads are not cropped when printing.
 *
 * PDF `/Rotate` is clockwise; pdf-lib `drawPage({ rotate })` is counterclockwise,
 * so we bake the opposite angle. Applying `/Rotate` as-is made ECR pages appear upside-down.
 */
async function drawSourcePageFittedToA4(
  output: Awaited<ReturnType<typeof PDFDocument.create>>,
  sourcePage: PDFPage,
  margin = 10,
) {
  // PDF page Rotate is clockwise degrees.
  const pageRotateCw = ((Number(sourcePage.getRotation()?.angle) || 0) % 360 + 360) % 360;
  // embedPages ignores /Rotate (raw media content). Convert CW → CCW for drawPage.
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

/** Append every page from `source` onto `output`, each fitted onto an A4 sheet. */
export async function appendPdfPagesFittedToA4(
  output: Awaited<ReturnType<typeof PDFDocument.create>>,
  source: Awaited<ReturnType<typeof PDFDocument.load>>,
  margin = 10,
) {
  const count = source.getPageCount();
  for (let index = 0; index < count; index += 1) {
    await drawSourcePageFittedToA4(output, source.getPage(index), margin);
  }
}

/** Triggers a real file download from a Blob (more reliable than rapid successive doc.save calls). */
export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2_000);
}

/** Opens the browser print dialog for a PDF blob. */
export function printBlob(blob: Blob) {
  const url = URL.createObjectURL(blob);
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  Object.assign(frame.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    // The dialog is non-blocking in some browsers, so keep the frame alive long enough to print.
    window.setTimeout(() => {
      frame.remove();
      URL.revokeObjectURL(url);
    }, 60_000);
  };
  frame.src = url;
  document.body.appendChild(frame);
}

/** Opens the browser print dialog for a generated PDF, keeping its A4 page size. */
export function printPdf(doc: PdfDocument) {
  printBlob(doc.output('blob'));
}

export function finishPdf(doc: PdfDocument, fileName: string, action: PdfAction = 'download'): Blob | void {
  if (action === 'print') {
    printPdf(doc);
    return;
  }
  const blob = doc.output('blob');
  if (action === 'blob') return blob;
  downloadBlob(blob, fileName);
}

/** Delivers a finished PDF blob as download, print, or raw blob. */
export function finishPdfBlob(blob: Blob, fileName: string, action: PdfAction = 'download'): Blob | void {
  if (action === 'print') {
    printBlob(blob);
    return;
  }
  if (action === 'blob') return blob;
  downloadBlob(blob, fileName);
}
