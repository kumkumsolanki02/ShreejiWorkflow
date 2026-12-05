const mongoose = require('mongoose');

const MATCH_STATUSES = [
  'EXACT_MATCH',
  'REVIEW_REQUIRED',
  'UNMATCHED',
  'NON_EMPLOYEE_TRANSACTION',
];

const bankStatementTransactionSchema = new mongoose.Schema(
  {
    month: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    sourceFileName: { type: String, trim: true, maxlength: 255, default: '' },
    pageNumber: { type: Number, default: 1 },
    rowIndex: { type: Number, default: 0 },
    txnNo: { type: String, trim: true, maxlength: 40, default: '' },
    transactionType: { type: String, trim: true, maxlength: 40, default: 'OTHER' },
    transactionReference: { type: String, trim: true, maxlength: 80, default: '' },
    debitCredit: { type: String, trim: true, maxlength: 8, default: '' },
    extractionConfidence: { type: Number, default: 0 },
    chequeNo: { type: String, trim: true, maxlength: 40, default: '-' },
    balance: { type: String, trim: true, maxlength: 60, default: '' },
    cleanDescription: { type: String, trim: true, maxlength: 2000, default: '' },
    transactionDate: { type: String, trim: true, maxlength: 40, default: '' },
    particulars: { type: String, trim: true, maxlength: 5000, default: '' },
    beneficiaryName: { type: String, trim: true, maxlength: 200, default: '' },
    accountNumber: { type: String, trim: true, maxlength: 40, default: '' },
    ifsc: { type: String, trim: true, uppercase: true, maxlength: 20, default: '' },
    maskedAccountLast4: { type: String, trim: true, maxlength: 8, default: '' },
    amount: { type: Number, default: 0 },
    status: { type: String, enum: MATCH_STATUSES, required: true, default: 'UNMATCHED' },
    matchingLevel: { type: Number, default: 6 },
    matchingMethod: { type: String, trim: true, maxlength: 80, default: 'UNMATCHED' },
    confidenceScore: { type: Number, default: 0 },
    matchingReasons: { type: [String], default: [] },
    reviewStatus: { type: String, trim: true, maxlength: 40, default: 'UNMATCHED' },
    matchedEmployeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', default: null },
    matchedEmployeeName: { type: String, trim: true, maxlength: 120, default: '' },
    organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    locationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Location', default: null },
    locationName: { type: String, trim: true, maxlength: 200, default: '' },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

bankStatementTransactionSchema.index({ month: 1, locationId: 1, status: 1 });
bankStatementTransactionSchema.index({ month: 1, status: 1 });
bankStatementTransactionSchema.index({ month: 1, sourceFileName: 1 });
bankStatementTransactionSchema.index({ expiresAt: 1 });

module.exports = mongoose.models.BankStatementTransaction
  || mongoose.model('BankStatementTransaction', bankStatementTransactionSchema);
module.exports.MATCH_STATUSES = MATCH_STATUSES;
