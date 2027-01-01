const {
  deleteLocationEInvoice,
  deleteStatutorySource,
  distributeStatutoryDocuments,
  getStatutoryDocumentFile,
  getStatutorySourceFile,
  listBankStatementTransactions,
  listStatutoryDocuments,
  uploadLocationEInvoice,
} = require('../services/statutoryDocumentService');
const { generateLocationBankStatementClonePdf } = require('../services/bankStatementClonePdfService');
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

async function listBankTransactions(req, res) {
  const result = await listBankStatementTransactions({
    month: typeof req.query.month === 'string' ? req.query.month : undefined,
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    locationId: typeof req.query.locationId === 'string' ? req.query.locationId : undefined,
    organizationId: typeof req.query.organizationId === 'string' ? req.query.organizationId : undefined,
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    page: req.query.page,
    limit: req.query.limit,
  });
  res.json(result);
}

async function downloadBankStatementClone(req, res) {
  const document = await generateLocationBankStatementClonePdf({
    organizationId: req.params.organizationId,
    locationId: req.params.locationId,
    month: req.params.month,
  });
  return sendInlineFile(res, document);
}

async function uploadEInvoice(req, res) {
  if (!req.file?.buffer) throw httpError(400, 'Upload an E-Invoice file.');
  const document = await uploadLocationEInvoice({
    organizationId: req.params.organizationId,
    locationId: req.params.locationId,
    month: req.params.month,
    uploadedBy: req.user.id || req.user._id,
    file: {
      buffer: req.file.buffer,
      originalname: req.file.originalname,
      mimetype: req.file.mimetype,
    },
  });
  res.status(201).json({ document });
}

async function removeEInvoice(req, res) {
  const result = await deleteLocationEInvoice({
    organizationId: req.params.organizationId,
    locationId: req.params.locationId,
    month: req.params.month,
  });
  res.json(result);
}

module.exports = {
  distribute,
  list,
  download,
  downloadSource,
  removeSource,
  listBankTransactions,
  downloadBankStatementClone,
  uploadEInvoice,
  removeEInvoice,
};
