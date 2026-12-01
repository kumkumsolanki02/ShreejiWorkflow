// Re-split Nov 2026 bank / ESIC (and optional ECR) uploads with improved matching.
// Run: node src/scripts/reprocess-statutory-nov.js --yes
require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
const User = require('../models/User');
const { reprocessStatutoryDocuments } = require('../services/statutoryDocumentService');

const MONTH = process.env.STATUTORY_MONTH || '2026-11';
const TYPES = ['bank_statement', 'esic', 'epf_ecr'];

async function main() {
  if (!process.argv.includes('--yes')) {
    throw new Error('Run with --yes to reprocess statutory uploads into location PDFs.');
  }
  if (!process.env.MONGODB_URI) throw new Error('Set MONGODB_URI before running.');

  await mongoose.connect(process.env.MONGODB_URI);
  const adminDoc = await User.findOne({ role: 'admin', status: 'active' }).lean();
  const uploadedBy = adminDoc ? adminDoc._id : undefined;

  for (const docType of TYPES) {
    try {
      const result = await reprocessStatutoryDocuments({ month: MONTH, docType, uploadedBy });
      console.log(
        `${docType}: locations=${result.locationCount}, matchedPages=${result.matchedPages}/${result.totalPages}, employees=${result.employeeCount}`
          + (result.warning ? ` · ${result.warning}` : ''),
      );
    } catch (error) {
      console.error(`${docType}: ${error.message || error}`);
    }
  }

  await mongoose.disconnect();
  console.log('Done.');
}

main().catch(async (error) => {
  console.error(error.message || error);
  try { await mongoose.disconnect(); } catch (_) { /* ignore */ }
  process.exit(1);
});
