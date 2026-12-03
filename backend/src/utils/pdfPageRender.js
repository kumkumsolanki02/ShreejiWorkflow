const { createCanvas } = require('@napi-rs/canvas');

let mupdfPromise;

async function loadMupdf() {
  if (!mupdfPromise) mupdfPromise = import('mupdf');
  return mupdfPromise;
}

function openPdfDocument(mupdf, buffer, password = '') {
  return password
    ? mupdf.Document.openDocument(buffer, 'application/pdf', password)
    : mupdf.Document.openDocument(buffer, 'application/pdf');
}

/**
 * Render one original PDF page via MuPDF.
 * highlights: [{ x, y, width, height }] in PDF text space (origin bottom-left).
 * Set returnCanvas:true to avoid an early JPEG encode (bank print path).
 */
async function renderPdfPageImage(buffer, pageIndex, {
  password = '',
  scale = 3,
  highlights = [],
  format = 'png',
  quality = 0.96,
  highlightFill = 'rgba(255, 210, 0, 0.62)',
  returnCanvas = false,
  doc = null,
} = {}) {
  const mupdf = await loadMupdf();
  const pdf = doc || openPdfDocument(mupdf, buffer, password);
  const pageCount = pdf.countPages();
  if (pageIndex < 0 || pageIndex >= pageCount) {
    throw new Error(`PDF page ${pageIndex + 1} is out of range (${pageCount} pages).`);
  }

  const page = pdf.loadPage(pageIndex);
  const bounds = page.getBounds(); // [x0, y0, x1, y1]
  const pageWidth = bounds[2] - bounds[0];
  const pageHeight = bounds[3] - bounds[1];
  const matrix = mupdf.Matrix.scale(scale, scale);
  const pixmap = page.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB, false, true);
  const width = pixmap.getWidth();
  const height = pixmap.getHeight();
  const pixels = pixmap.getPixels();

  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  const imageData = context.createImageData(width, height);
  for (let i = 0, j = 0; i < pixels.length; i += 3, j += 4) {
    imageData.data[j] = pixels[i];
    imageData.data[j + 1] = pixels[i + 1];
    imageData.data[j + 2] = pixels[i + 2];
    imageData.data[j + 3] = 255;
  }
  context.putImageData(imageData, 0, 0);

  if (highlights.length) {
    context.save();
    // Multiply keeps black PDF text 100% crisp while highlighting the full row in yellow.
    context.globalCompositeOperation = 'multiply';
    context.fillStyle = highlightFill;
    for (const rect of highlights) {
      const x = (Number(rect.x) || 0) * scale;
      const h = Math.max(Number(rect.height) || 10, 10) * scale;
      // PDF text y is from bottom-left; canvas y is from top-left.
      const y = (pageHeight - (Number(rect.y) || 0)) * scale - h;
      const w = Math.max(Number(rect.width) || 24, 24) * scale;
      context.fillRect(x, y, w, h);
    }
    context.restore();
  }

  if (returnCanvas) {
    return {
      canvas,
      bytes: null,
      format: 'canvas',
      png: null,
      width: pageWidth,
      height: pageHeight,
      pixelWidth: width,
      pixelHeight: height,
    };
  }

  const useJpeg = format !== 'png';
  const bytes = useJpeg
    ? canvas.toBuffer('image/jpeg', quality)
    : canvas.toBuffer('image/png');

  return {
    bytes,
    format: useJpeg ? 'jpeg' : 'png',
    png: bytes,
    width: pageWidth,
    height: pageHeight,
    pixelWidth: width,
    pixelHeight: height,
  };
}

/** @deprecated Prefer renderPdfPageImage — kept for older call sites. */
async function renderPdfPagePng(buffer, pageIndex, options = {}) {
  return renderPdfPageImage(buffer, pageIndex, { ...options, format: options.format || 'jpeg' });
}

module.exports = {
  loadMupdf,
  openPdfDocument,
  renderPdfPageImage,
  renderPdfPagePng,
};
