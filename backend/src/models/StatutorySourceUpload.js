const mongoose = require('mongoose');

const DOC_TYPES = [
	'bank_statement',
	'epf_ecr',
	'esic',
	'payment_confirmation_receipt',
	'pf_provisional_challan',
	'esic_transaction_details',
	'esic_transaction_details_2',
	'extra_documents',
];

const statutorySourceUploadSchema = new mongoose.Schema(
  {
    month: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    docType: { type: String, enum: DOC_TYPES, required: true },
    fileName: { type: String, maxlength: 255, default: '' },
    mimeType: { type: String, maxlength: 120, default: 'application/pdf' },
    size: { type: Number, default: 0 },
    file: { type: Buffer, required: false, select: false },
    cloudinaryPublicId: { type: String, trim: true, maxlength: 300, default: '' },
    cloudinaryUrl: { type: String, trim: true, maxlength: 500, default: '' },
    cloudinaryResourceType: { type: String, enum: ['raw', 'image', 'auto', ''], default: 'raw' },
    expiresAt: { type: Date, required: true },
    pageCount: { type: Number, default: 0 },
    locationCount: { type: Number, default: 0 },
    matchedEmployeeCount: { type: Number, default: 0 },
    matchedPages: { type: Number, default: 0 },
    sourceFileNames: { type: [String], default: [] },
    statementHeader: { type: mongoose.Schema.Types.Mixed, default: null },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

statutorySourceUploadSchema.index({ month: 1, docType: 1 });
statutorySourceUploadSchema.index({ expiresAt: 1 });

module.exports = mongoose.models.StatutorySourceUpload
  || mongoose.model('StatutorySourceUpload', statutorySourceUploadSchema);
module.exports.DOC_TYPES = DOC_TYPES;
