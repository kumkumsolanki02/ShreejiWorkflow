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
	'e_invoice',
];
const RETENTION_MONTHS = 5;

const locationStatutoryDocumentSchema = new mongoose.Schema(
  {
    organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    locationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Location', required: true },
    month: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    docType: { type: String, enum: DOC_TYPES, required: true },
    fileName: { type: String, maxlength: 255, default: '' },
    mimeType: { type: String, maxlength: 120, default: 'application/pdf' },
    size: { type: Number, default: 0 },
    /** Legacy Mongo buffer — new uploads store on Cloudinary only. */
    file: { type: Buffer, required: false, select: false },
    cloudinaryPublicId: { type: String, trim: true, maxlength: 300, default: '' },
    cloudinaryUrl: { type: String, trim: true, maxlength: 500, default: '' },
    expiresAt: { type: Date, required: true },
    pageCount: { type: Number, default: 0 },
    pageNumbers: { type: [Number], default: [] },
    matchedEmployeeIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Employee' }],
    matchedEmployeeCount: { type: Number, default: 0 },
    sourceFileNames: { type: [String], default: [] },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

locationStatutoryDocumentSchema.index(
  { organizationId: 1, locationId: 1, month: 1, docType: 1 },
  { unique: true },
);
locationStatutoryDocumentSchema.index({ month: 1, docType: 1 });
locationStatutoryDocumentSchema.index({ expiresAt: 1 });

module.exports = mongoose.models.LocationStatutoryDocument
  || mongoose.model('LocationStatutoryDocument', locationStatutoryDocumentSchema);
module.exports.DOC_TYPES = DOC_TYPES;
module.exports.RETENTION_MONTHS = RETENTION_MONTHS;
