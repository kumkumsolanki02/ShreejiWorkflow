import { degrees, PDFDocument } from 'pdf-lib';

type PdfDocument = InstanceType<typeof import('jspdf').jsPDF>;

export type PdfAction = 'download' | 'print' | 'blob';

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
