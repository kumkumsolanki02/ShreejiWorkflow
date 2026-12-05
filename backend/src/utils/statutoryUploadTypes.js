const { httpError } = require('./httpError');

/** Allowed statutory upload kinds shown in the UI. */
const STATUTORY_UPLOAD_KINDS = [
  { ext: 'pdf', label: 'PDF', mime: ['application/pdf'] },
  { ext: 'xlsx', label: 'Excel', mime: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'] },
  { ext: 'xls', label: 'Excel 97-2003', mime: ['application/vnd.ms-excel'] },
  { ext: 'csv', label: 'CSV', mime: ['text/csv', 'application/csv', 'text/plain'] },
  { ext: 'png', label: 'PNG', mime: ['image/png'] },
  { ext: 'jpg', label: 'JPG', mime: ['image/jpeg'] },
  { ext: 'webp', label: 'WEBP', mime: ['image/webp'] },
];

const ALLOWED_EXTENSIONS = new Set(STATUTORY_UPLOAD_KINDS.flatMap((kind) => (
  kind.ext === 'jpg' ? ['jpg', 'jpeg'] : [kind.ext]
)));

const ALLOWED_MIME_TYPES = new Set([
  ...STATUTORY_UPLOAD_KINDS.flatMap((kind) => kind.mime),
  'application/octet-stream',
  'image/jpg',
]);

function fileExtension(fileName = '') {
  const match = /\.([a-z0-9]+)$/i.exec(String(fileName));
  return match ? match[1].toLowerCase() : '';
}

function isAllowedStatutoryUpload(file = {}) {
  const name = String(file.originalname || file.name || '').toLowerCase();
  const mime = String(file.mimetype || file.type || '').toLowerCase();
  const ext = fileExtension(name);
  if (ext && ALLOWED_EXTENSIONS.has(ext)) return true;
  if (mime && ALLOWED_MIME_TYPES.has(mime)) return true;
  return false;
}

function assertAllowedStatutoryUpload(file) {
  if (!isAllowedStatutoryUpload(file)) {
    throw httpError(400, 'Upload PDF, Excel (XLSX/XLS), CSV, PNG, JPG, or WEBP files only.');
  }
}

function isPdfUpload(file = {}) {
  const name = String(file.originalname || file.name || '').toLowerCase();
  const mime = String(file.mimetype || file.type || '').toLowerCase();
  return mime === 'application/pdf' || name.endsWith('.pdf');
}

/** Prefer extension when browsers/multer send application/octet-stream. */
function contentTypeForUpload(fileName = '', mimeType = '') {
  const ext = fileExtension(fileName);
  if (ext === 'pdf') return 'application/pdf';
  if (ext === 'xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (ext === 'xls') return 'application/vnd.ms-excel';
  if (ext === 'csv') return 'text/csv';
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  const mime = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (mime && mime !== 'application/octet-stream') return mime;
  return 'application/octet-stream';
}

function inlineContentDisposition(fileName = 'file') {
  const safe = String(fileName || 'file').replace(/[\r\n"]/g, '_');
  const encoded = encodeURIComponent(safe);
  return `inline; filename="${safe}"; filename*=UTF-8''${encoded}`;
}

function acceptAttribute() {
  return [
    '.pdf',
    '.xlsx',
    '.xls',
    '.csv',
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel',
    'text/csv',
    'image/png',
    'image/jpeg',
    'image/webp',
  ].join(',');
}

function uploadHint() {
  return 'PDF, Excel, CSV, PNG, JPG, WEBP · multiple files · up to 25 MB each';
}

module.exports = {
  STATUTORY_UPLOAD_KINDS,
  ALLOWED_EXTENSIONS,
  acceptAttribute,
  assertAllowedStatutoryUpload,
  contentTypeForUpload,
  fileExtension,
  inlineContentDisposition,
  isAllowedStatutoryUpload,
  isPdfUpload,
  uploadHint,
};
