const {
  deleteStatutorySource,
  distributeStatutoryDocuments,
  getStatutoryDocumentFile,
  getStatutorySourceFile,
  listStatutoryDocuments,
} = require('../services/statutoryDocumentService');
const { httpError } = require('../utils/httpError');
const { contentTypeForUpload, inlineContentDisposition } = require('../utils/statutoryUploadTypes');

function sendInlineFile(res, document) {
  const fileName = document.fileName || 'file';
  const contentType = contentTypeForUpload(fileName, document.mimeType);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', inlineContentDisposition(fileName));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=60');
  if (Buffer.isBuffer(document.file)) {
    res.setHeader('Content-Length', document.file.length);
    return res.end(document.file);
  }
  return res.send(document.file);
}

async function distribute(req, res) {
  const docType = String(req.body.docType || '').trim();
  const month = String(req.body.month || '').trim();
  const password = String(req.body.password || '').trim();
  const uploaded = Array.isArray(req.files) ? req.files : (req.file ? [req.file] : []);
  if (!uploaded.length) throw httpError(400, 'Upload at least one file.');

  const result = await distributeStatutoryDocuments({
    docType,
    month,
    password,
    uploadedBy: req.user.id || req.user._id,
    files: uploaded.map((file) => ({
      buffer: file.buffer,
      originalname: file.originalname,
      mimetype: file.mimetype,
    })),
  });

  res.status(201).json(result);
}

async function list(req, res) {
  const result = await listStatutoryDocuments({
    month: typeof req.query.month === 'string' ? req.query.month : undefined,
    docType: typeof req.query.docType === 'string' ? req.query.docType : undefined,
    organizationId: typeof req.query.organizationId === 'string' ? req.query.organizationId : undefined,
    locationId: typeof req.query.locationId === 'string' ? req.query.locationId : undefined,
  });
  res.json(result);
}

async function download(req, res) {
  const document = await getStatutoryDocumentFile({
    organizationId: req.params.organizationId,
    locationId: req.params.locationId,
    month: req.params.month,
    docType: req.params.docType,
  });
  return sendInlineFile(res, document);
}

async function downloadSource(req, res) {
  const document = await getStatutorySourceFile(req.params.sourceId);
  return sendInlineFile(res, document);
}

async function removeSource(req, res) {
  const result = await deleteStatutorySource(req.params.sourceId);
  res.json(result);
}

module.exports = { distribute, list, download, downloadSource, removeSource };
