const express = require('express');
const mongoose = require('mongoose');
const multer = require('multer');
const {
  distribute,
  download,
  downloadBankStatementClone,
  downloadSource,
  list,
  listBankTransactions,
  removeEInvoice,
  removeSource,
  uploadEInvoice,
} = require('../controllers/statutoryDocumentController');
const { requireAuth, requireRole } = require('../middleware/auth');
const { httpError } = require('../utils/httpError');
const { isAllowedStatutoryUpload } = require('../utils/statutoryUploadTypes');

const router = express.Router();

const uploadStatutory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 10 },
  fileFilter(req, file, callback) {
    if (!isAllowedStatutoryUpload(file)) {
      return callback(httpError(400, 'Upload PDF, Excel (XLSX/XLS), CSV, PNG, JPG, or WEBP files only.'));
    }
    return callback(null, true);
  },
});

function parseStatutoryUpload(req, res, next) {
  uploadStatutory.array('files', 10)(req, res, (error) => {
    if (!error) return next();
    if (error.statusCode) return next(error);
    if (error.code === 'LIMIT_FILE_SIZE') return next(httpError(413, 'Each file must be 25 MB or smaller.'));
    if (error.code === 'LIMIT_FILE_COUNT') return next(httpError(400, 'Upload up to 10 files at a time.'));
    return next(httpError(400, 'Unable to read the uploaded file.'));
  });
}

function parseSingleStatutoryUpload(req, res, next) {
  uploadStatutory.single('file')(req, res, (error) => {
    if (!error) return next();
    if (error.statusCode) return next(error);
    if (error.code === 'LIMIT_FILE_SIZE') return next(httpError(413, 'The file must be 25 MB or smaller.'));
    return next(httpError(400, 'Unable to read the uploaded file.'));
  });
}

function requireDatabase(req, res, next) {
  if (mongoose.connection.readyState !== 1) {
    return next(httpError(503, 'The database is not available.'));
  }
  return next();
}

router.use(requireAuth, requireRole('admin'), requireDatabase);
router.get('/', list);
router.get('/bank-transactions', listBankTransactions);
router.post('/distribute', parseStatutoryUpload, distribute);
router.get('/sources/:sourceId/file', downloadSource);
router.delete('/sources/:sourceId', removeSource);
router.get('/:organizationId/:locationId/:month/bank-statement-clone/file', downloadBankStatementClone);
router.post('/:organizationId/:locationId/:month/e-invoice', parseSingleStatutoryUpload, uploadEInvoice);
router.delete('/:organizationId/:locationId/:month/e-invoice', removeEInvoice);
router.get('/:organizationId/:locationId/:month/:docType/file', download);

module.exports = router;
