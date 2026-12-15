/**
 * Strict, priority-based Bank Statement Employee Matching & Full-Row PDF Highlighting engine.
 *
 * PRIMARY GOAL: ZERO FALSE-POSITIVE EMPLOYEE ASSIGNMENTS.
 * - Reads existing employees only; never creates or mutates employee records.
 * - Explicit priority order:
 *     Level 1: Exact Account Number + IFSC
 *     Level 2: Exact Full Account Number (when IFSC is missing)
 *     Level 3: Unique Normalized Name + Reliable Location + Supporting Evidence (only when full account is unavailable)
 *     Level 4: Partial / Masked Account Number (manual REVIEW_REQUIRED only)
 *     Level 5: Fuzzy Name Matching (candidate REVIEW_REQUIRED only)
 *     Level 6: Unmatched / Non-Employee Transaction
 * - Lower-priority rules never override a higher-priority verified result or a conflicting full account number.
 * - Only EXACT_MATCH transactions receive full-row yellow PDF highlights.
 */

const MATCH_STATUS = Object.freeze({
  EXACT_MATCH: 'EXACT_MATCH',
  REVIEW_REQUIRED: 'REVIEW_REQUIRED',
  UNMATCHED: 'UNMATCHED',
  NON_EMPLOYEE_TRANSACTION: 'NON_EMPLOYEE_TRANSACTION',
});

const REVIEW_STATUS = Object.freeze({
  CONFIRMED: 'CONFIRMED',
  PENDING_REVIEW: 'PENDING_REVIEW',
  UNMATCHED: 'UNMATCHED',
  IGNORED_NON_EMPLOYEE: 'IGNORED_NON_EMPLOYEE',
});

const MATCHING_METHOD = Object.freeze({
  EXACT_ACCOUNT_IFSC: 'EXACT_ACCOUNT_IFSC',
  EXACT_ACCOUNT_ONLY: 'EXACT_ACCOUNT_ONLY',
  NAME_LOCATION_SUPPORTING: 'NAME_LOCATION_SUPPORTING',
  MASKED_ACCOUNT_REVIEW: 'MASKED_ACCOUNT_REVIEW',
  FUZZY_NAME_CANDIDATE: 'FUZZY_NAME_CANDIDATE',
  NON_EMPLOYEE: 'NON_EMPLOYEE',
  UNMATCHED: 'UNMATCHED',
});

const IFSC_REGEX = /\b([A-Z]{4}0[A-Z0-9]{6})\b/i;
const DATE_START_REGEX = /^\s*(\d{1,2}[\/\-](?:\d{1,2}|[A-Za-z]{3})[\/\-]\d{2,4}|\d{4}[\/\-]\d{1,2}[\/\-]\d{1,2})\b/;
const TX_MARKER_REGEX = /\b(?:NEFT_OUT|IMPS_OUT|RTGS_OUT|NEFT_IN|IMPS_IN|RTGS_IN|NRTGS|NEFT|IMPS|RTGS|UPI|IFT|BY TRANSFER|TO TRANSFER|SWEEP\s+TRANSFER)\s*[:\/\-]|\bTo\s*:\s*[X*]{2,}\d{4}\s*:/i;
const HEADER_FOOTER_REGEX = /^(?:page\s+\d+(?:\s+of\s+\d+)?|statement\s+of\s+account|account\s+statement|date\s+particulars|txn\s+date|value\s+date|opening\s+balance|closing\s+balance|brought\s+forward|carried\s+forward|balance\s+[bc]\/f|total\b|end\s+of\s+statement|\*{3,}|-{5,}|_{5,})/i;
const NON_EMPLOYEE_PATTERN = /\b(?:POWER\s+GRID\s+CORPORATION|NHPC\s+LIMITED|EPFO?|SHREEJI\s+CARETAKER(?:\s+COM(?:PANY)?)?|NRTGS|SWEEP\s+TRANSFER|REPAYMENT\s+CREDIT|NEFT_IN|IMPS_IN|RTGS_IN|SMS\s*CH(?:AR)?G(?:E|ES)?|BANK\s*CH(?:AR)?G(?:E|ES)?|SERVICE\s*CH(?:AR)?G(?:E|ES)?|NEFT\s*CH(?:AR)?G(?:E|ES)?|RTGS\s*CH(?:AR)?G(?:E|ES)?|IMPS\s*CH(?:AR)?G(?:E|ES)?|TRANSFER\s*CH(?:AR)?G(?:E|ES)?|MIN(?:IMUM)?\s*BAL(?:ANCE)?\s*CH(?:AR)?G(?:E|ES)?|CHEQUE\s*(?:RETURN|BOUNCE)\s*CH(?:AR)?G(?:E|ES)?|DEBIT\s*CARD\s*(?:ANNUAL\s*)?FEE|AMC\s*CH(?:AR)?G(?:E|ES)?|ANNUAL\s*MAINTENANCE\s*CH(?:AR)?G(?:E|ES)?|GST\b|CGST\b|SGST\b|IGST\b|TDS\b|INTEREST\s*(?:PAID|CREDITED|CAPITALIZED|EARNED)|INT\.?\s*PD\b|ATM\s*(?:WDL|CASH|WITHDRAWAL)|CASH\s*(?:WITHDRAWAL|DEPOSIT)|SELF\s*WITHDRAWAL|AUTO\s*DEBIT|EMI\s*(?:RECOVERY|DEBIT)|LOAN\s*(?:RECOVERY|EMI)|ELECTRICITY\s*BILL|UTILITY\s*BILL|TAX\s*PAYMENT|INCOME\s*TAX|OPENING\s*BALANCE|CLOSING\s*BALANCE|BALANCE\s*B\/F|BALANCE\s*C\/F|RETURN(?:ED)?\s*(?:NEFT|IMPS|RTGS|TXN|TRANSACTION|CREDIT|DEBIT)?)\b/i;

/**
 * Normalize a bank account number as a string.
 * - Never converts to JS Number.
 * - Preserves leading zeros.
 * - Removes spaces and non-digit formatting characters.
 */
function normalizeAccountNumber(value) {
  if (value === null || value === undefined) return '';
  const str = String(value).trim();
  if (!str) return '';
  // Reject masked values (e.g. XXXX1125) from being treated as full account numbers.
  if (/[xX*]{2,}/.test(str)) return '';
  return str.replace(/\D/g, '');
}

/**
 * Normalize an Indian IFSC code (11 characters: 4 letters + '0' + 6 alphanumerics).
 */
function normalizeIFSC(value) {
  if (value === null || value === undefined) return '';
  const cleaned = String(value)
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(cleaned) ? cleaned : '';
}

/**
 * Normalize a person's name for comparison while preserving the original name on records.
 * - Unicode NFKC + strip combining diacritics
 * - Lowercase
 * - Punctuation replaced with spaces
 * - Collapse multiple spaces and trim
 */
function normalizeName(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalize a location string consistently for reliable comparison.
 */
function normalizeLocation(value) {
  return normalizeName(value);
}

function digitsOnly(value) {
  return String(value || '').replace(/\D/g, '');
}

/**
 * Detect masked account notation such as "To:XXXX1125", "XXXX1125", "XX1125", "******1125".
 * Returns the last 4 digits as a string, or '' if none found.
 */
function extractMaskedAccountLast4(text) {
  const str = String(text || '');
  const patterns = [
    /(?:to\s*[:\-]?\s*|a\/c\s*[:\-]?\s*|ac\s*[:\-]?\s*|acct\s*[:\-]?\s*)?(?:[xX*]{2,})(\d{4})\b/,
    /\b(?:xx|xxx|xxxx|\*{2,})[\s\-]*(\d{4})\b/i,
  ];
  for (const regex of patterns) {
    const match = regex.exec(str);
    if (match?.[1]) return match[1];
  }
  return '';
}

function parseAmountValue(raw) {
  if (raw === null || raw === undefined || raw === '') return 0;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  const cleaned = String(raw).replace(/,/g, '').trim();
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : 0;
}

function amountsClose(expected, actual, tolerance = 1) {
  const a = Number(expected) || 0;
  const b = Number(actual) || 0;
  if (a <= 0 || b <= 0) return false;
  return Math.abs(a - b) <= tolerance;
}

/**
 * Optimal String Alignment (Damerau-Levenshtein) edit distance for fuzzy candidate scoring (Level 5 only).
 * Treats adjacent character transpositions (e.g. "Rhaul" vs "Rahul") as a single edit.
 */
function levenshteinDistance(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i += 1) dp[i][0] = i;
  for (let j = 0; j <= b.length; j += 1) dp[0][j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[a.length][b.length];
}

function nameSimilarity(normA, normB) {
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  const maxLen = Math.max(normA.length, normB.length);
  if (maxLen < 4) return 0;
  const dist = levenshteinDistance(normA, normB);
  const fullScore = 1 - dist / maxLen;

  // Also compare compact (no-space) form to handle minor OCR spacing errors.
  const compactA = normA.replace(/\s+/g, '');
  const compactB = normB.replace(/\s+/g, '');
  const compactMax = Math.max(compactA.length, compactB.length);
  const compactScore = compactMax >= 4
    ? 1 - levenshteinDistance(compactA, compactB) / compactMax
    : 0;

  return Math.max(fullScore, compactScore);
}

/**
 * Build read-only, non-destructive lookup indexes from existing database employees.
 * Stores arrays at every key so duplicate names / duplicate accounts are never silently overwritten.
 */
function buildBankEmployeeIndex(employees = [], { locationMap = new Map(), wages = new Map() } = {}) {
  const byAccountAndIfsc = new Map();
  const byAccount = new Map();
  const byLast4 = new Map();
  const byNormalizedName = new Map();
  const knownLocations = new Set();
  const records = [];

  const pushMap = (map, key, entry) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    const list = map.get(key);
    if (!list.includes(entry)) list.push(entry);
  };

  for (const employee of employees) {
    if (!employee) continue;
    // Respect active/inactive rules: skip disabled/inactive employees if status is present.
    if (employee.status && String(employee.status).toLowerCase() !== 'active') continue;

    const id = String(employee._id || employee.id || '');
    const normAccount = normalizeAccountNumber(employee.bankAccountNumber);
    const normIfsc = normalizeIFSC(employee.bankRoutingCode || employee.ifsc || employee.ifscCode);
    const normName = normalizeName(employee.name);
    const normHolderName = normalizeName(employee.bankAccountHolder);
    const rawLocation = employee.locationName
      || employee.location?.name
      || locationMap.get(String(employee.locationId || ''))?.name
      || locationMap.get(String(employee.locationId || ''))?.workName
      || '';
    const normLocation = normalizeLocation(rawLocation);
    const phone = digitsOnly(employee.phone || employee.mobileNumber);
    const phoneLast10 = phone.length >= 10 ? phone.slice(-10) : '';
    const aadhaar = digitsOnly(employee.aadhaarNumber);
    const aadhaarLast4 = aadhaar.length >= 4 ? aadhaar.slice(-4) : '';
    const last4 = normAccount.length >= 4 ? normAccount.slice(-4) : '';
    const wage = wages instanceof Map ? (Number(wages.get(id)) || 0) : 0;

    // Never mutate the caller's employee object; wrap in a read-only entry.
    const entry = {
      id,
      employee,
      normAccount,
      normIfsc,
      normName,
      normHolderName,
      normLocation,
      phoneLast10,
      aadhaarLast4,
      last4,
      wage,
    };

    records.push(entry);
    if (normLocation && normLocation.length >= 4) knownLocations.add(normLocation);

    if (normAccount && normIfsc) {
      pushMap(byAccountAndIfsc, `${normAccount}|${normIfsc}`, entry);
    }
    if (normAccount) {
      pushMap(byAccount, normAccount, entry);
    }
    if (last4) {
      pushMap(byLast4, last4, entry);
    }
    if (normName) {
      pushMap(byNormalizedName, normName, entry);
    }
    if (normHolderName && normHolderName !== normName) {
      pushMap(byNormalizedName, normHolderName, entry);
    }
  }

  return {
    records,
    byAccountAndIfsc,
    byAccount,
    byLast4,
    byNormalizedName,
    knownLocations: [...knownLocations],
  };
}

function cleanExtractedBeneficiary(raw) {
  return String(raw || '')
    .replace(/\b[A-Z]{4}0[A-Z0-9]{6}\b/gi, ' ')
    .replace(/\b\d{1,3}(?:,\d{2,3})*\.\d{2}\b/g, ' ')
    .replace(/\b\d{2}[\/\-]\d{2}[\/\-]\d{2,4}\b/g, ' ')
    .replace(/\b[A-Z]{1,4}\d{5,16}\b/g, ' ')
    .replace(/\b\d{5,}\b/g, ' ')
    .replace(/\b(?:NEFT_OUT|IMPS_OUT|RTGS_OUT|NEFT_IN|IMPS_IN|RTGS_IN|NEFT|IMPS|RTGS|UPI|IFT|INB|P2A|P2M|TRANSFER|SALARY|PAYMENT|CHQ|TXN|UTR|REF)\b/gi, ' ')
    .replace(/\b(?:Cr|Dr)(?:\.(?!\w)|\b)/gi, ' ')
    .replace(/(?:^|\s)[.,:;–-]+(?=\s|$)/g, ' ')
    .replace(/[/|*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.,:;\-–/\s]+|[.,:;\-–/\s]+$/g, '')
    .trim();
}

function beneficiaryMatchesAccountOwner(normBeneficiary, entry) {
  if (!normBeneficiary || !entry?.normName) return false;
  if (normBeneficiary === entry.normName) return true;
  if (entry.normHolderName && normBeneficiary === entry.normHolderName) return true;
  const compactB = normBeneficiary.replace(/\s+/g, '');
  const compactE = entry.normName.replace(/\s+/g, '');
  if (compactB && compactE && (compactB === compactE || compactB.includes(compactE) || compactE.includes(compactB))) {
    return true;
  }
  const bTokens = normBeneficiary.split(' ').filter((t) => t.length >= 2);
  const eTokens = entry.normName.split(' ').filter((t) => t.length >= 2);
  if (!bTokens.length || !eTokens.length) return false;
  // First token (first name >= 3 chars) matches or majority of employee tokens appear in beneficiary
  if (eTokens[0].length >= 3 && bTokens.includes(eTokens[0])) return true;
  const overlap = eTokens.filter((t) => bTokens.includes(t)).length;
  return overlap >= Math.ceil(eTokens.length / 2) && overlap >= 1;
}

/**
 * PNB's text layer often attaches "(LOCALITY)CITY" to Branch Name while the printed
 * layout shows that fragment on Bank Address. Re-align to the visual statement.
 */
function normalizePnbBranchFields(header) {
  const next = { ...(header || {}) };
  let branchName = String(next.branchName || '').replace(/\s+/g, ' ').trim();
  let bankAddress = String(next.bankAddress || '').replace(/\s+/g, ' ').trim();
  const split = /^([A-Za-z][A-Za-z .'-]*?)\s+(\([^)]+\).+)$/.exec(branchName);
  if (split) {
    branchName = split[1].trim();
    const extra = split[2].trim();
    if (extra && !bankAddress.includes(extra)) {
      bankAddress = `${bankAddress} ${extra}`.replace(/\s+/g, ' ').trim();
    }
  }
  next.branchName = branchName;
  next.bankAddress = bankAddress;
  return next;
}

/**
 * Parse account statement header metadata (Account Number, Branch Details, Customer Details,
 * Statement Period) from Page 1 of an uploaded bank statement PDF.
 */
function parseBankStatementHeader(page1Text) {
  const text = String(page1Text || '').replace(/\s+/g, ' ').trim();
  if (!text) return {};

  const pick = (regex) => {
    const m = regex.exec(text);
    return m?.[1] ? m[1].replace(/\s+/g, ' ').trim() : '';
  };

  return normalizePnbBranchFields({
    accountNumber: pick(/Account\s+Statement\s+for\s+Account\s+Number\s+([A-Z0-9]+)/i),
    branchName: pick(/Branch\s+Name\s*:\s*(.+?)(?=\s+Bank\s+Address\s*:|\s+IFSC\s+Code\s*:|$)/i),
    bankAddress: pick(/Bank\s+Address\s*:\s*(.+?)(?=\s+City\s*:|\s+Pin\s*:|\s+IFSC\s+Code\s*:|$)/i),
    branchCity: pick(/Bank\s+Address\s*:.*?City\s*:\s*([^:]*?)(?=\s*Pin\s*:|\s+IFSC\s+Code\s*:|$)/i),
    branchPin: pick(/Bank\s+Address\s*:.*?Pin\s*:\s*(\d{5,8})/i) || pick(/\bPin\s*:\s*(\d{5,8})/i),
    branchIfsc: pick(/IFSC\s+Code\s*:\s*([A-Z]{4}0[A-Z0-9]{6})/i),
    accountName: pick(/Account\s+Name\s*:\s*(.+?)(?=\s+Customer\s+Address\s*:|\s+Nominee\s*:|$)/i),
    customerAddress: pick(/Customer\s+Address\s*:\s*(.+?)(?=\s+City\s*:|\s+Pin\s*:|\s+Nominee\s*:|$)/i),
    customerCity: pick(/Customer\s+Address\s*:.*?City\s*:\s*([^:]*?)(?=\s*Pin\s*:|\s+Nominee\s*:|$)/i),
    customerPin: pick(/Customer\s+Address\s*:.*?Pin\s*:\s*(\d{5,8})/i),
    nominee: pick(/Nominee\s*:\s*(.+?)(?=\s+Statement\s+Period\s*:|\s+Txn\s+No\.|$)/i),
    statementPeriod: pick(/Statement\s+Period\s*:\s*(.+?)(?=\s+Txn\s+No\.|\s+S\d{5,}|\s+T\d{5,}|\s+U\d{5,}|$)/i),
  });
}

function detectTransactionType(text) {
  if (/\bRETURN(?:ED)?\b/i.test(text)) return 'RETURN';
  if (/\bNEFT_OUT\b/i.test(text)) return 'NEFT_OUT';
  if (/\bNEFT_IN\b/i.test(text)) return 'NEFT_IN';
  if (/\bIMPS_OUT\b/i.test(text)) return 'IMPS_OUT';
  if (/\bIMPS_IN\b/i.test(text)) return 'IMPS_IN';
  if (/\bRTGS_OUT\b/i.test(text)) return 'RTGS_OUT';
  if (/\bRTGS_IN\b/i.test(text)) return 'RTGS_IN';
  if (/\bNRTGS\b/i.test(text)) return 'NRTGS';
  if (/\bSWEEP\s+TRANSFER\b/i.test(text)) return 'SWEEP_TRANSFER';
  if (/\bTo\s*:\s*[X*]{2,}\d{4}\s*:/i.test(text)) return 'MASKED_TRANSFER';
  if (/\bUPI\b/i.test(text)) return 'UPI';
  if (/\bNEFT\b/i.test(text)) return 'NEFT';
  if (/\bIMPS\b/i.test(text)) return 'IMPS';
  if (/\bRTGS\b/i.test(text)) return 'RTGS';
  return 'OTHER';
}

/**
 * Parse a bank transaction's raw text into structured fields.
 * Preserves leading zeros on account numbers and distinguishes masked accounts from full accounts.
 */
function parseBankTransactionText(rawText) {
  const text = String(rawText || '').replace(/\s+/g, ' ').trim();
  const dateMatch = DATE_START_REGEX.exec(text) || /\b(\d{2}[\/-]\d{2}[\/-]\d{4})\b/.exec(text);
  const txnNoMatch = /\b([A-Z]\d{6,12})\b/.exec(text);
  const refMatch = /(?:NEFT_OUT|IMPS_OUT|RTGS_OUT|NEFT_IN|IMPS_IN|RTGS_IN|NRTGS|NEFT|IMPS|RTGS|UPI|IFT)\s*[:\/\-]\s*([A-Z0-9]{8,24})\b/i.exec(text);
  const balanceMatch = /\b(\d{1,3}(?:,\d{2,3})*\.\d{2})\b/.exec(text);
  const crDrMatch = /\b(Cr|Dr)(?:\.(?!\w)|\b)/i.exec(text);
  const transactionType = detectTransactionType(text);
  const result = {
    rawText: text,
    descriptionRaw: String(rawText || ''),
    transactionType,
    transactionReference: refMatch ? refMatch[1].toUpperCase() : '',
    txnNo: txnNoMatch ? txnNoMatch[1] : '',
    debitCredit: crDrMatch ? crDrMatch[1].toUpperCase() : '',
    extractionConfidence: 0,
    chequeNo: '-',
    balance: balanceMatch ? `${balanceMatch[1]}${crDrMatch ? ` ${crDrMatch[1]}.` : ''}` : '',
    cleanDescription: '',
    transactionDate: dateMatch ? (dateMatch[1] || dateMatch[0]).trim() : '',
    beneficiary: '',
    accountNumber: '',
    ifsc: '',
    maskedAccountLast4: '',
    amount: 0,
    location: '',
    phone: '',
    isNonEmployeeHint: NON_EMPLOYEE_PATTERN.test(text) || transactionType === 'NEFT_IN' || transactionType === 'RETURN',
  };
  if (!text) return result;

  // 1. Detect masked account (e.g. To:XXXX0827:JITENDRAPAL SINGH)
  result.maskedAccountLast4 = extractMaskedAccountLast4(text);
  const maskedWithName = /\bTo\s*:\s*[X*]{2,}(\d{4})\s*:\s*([^/\n]{2,120})/i.exec(text);
  if (maskedWithName) {
    result.maskedAccountLast4 = maskedWithName[1];
    const candidateName = cleanExtractedBeneficiary(maskedWithName[2]);
    if (candidateName) {
      result.beneficiary = candidateName;
    }
  }

  // 2. Detect IFSC
  const ifscMatch = IFSC_REGEX.exec(text);
  if (ifscMatch) {
    result.ifsc = normalizeIFSC(ifscMatch[1]);
  }

  // 3. Pattern: NEFT_OUT/IMPS_OUT/RTGS_OUT:REF/BENEFICIARY/IFSC/ACCOUNT [- AMOUNT]
  const neftOut = /(?:NEFT_OUT|IMPS_OUT|RTGS_OUT|NEFT_IN|IMPS_IN|RTGS_IN):([^/\s]*)\/([^/]+)\/([A-Z]{4}0[A-Z0-9]{6})\/(\d{9,20})(?:\s*[-–]\s*([\d,]+\.\d{2}))?/i.exec(text);
  if (neftOut) {
    if (neftOut[1] && !result.transactionReference) result.transactionReference = neftOut[1].toUpperCase();
    result.beneficiary = cleanExtractedBeneficiary(neftOut[2]);
    result.ifsc = normalizeIFSC(neftOut[3]);
    result.accountNumber = normalizeAccountNumber(neftOut[4]);
    if (neftOut[5]) result.amount = parseAmountValue(neftOut[5]);
  }

  // 4. Pattern: NEFT_OUT/IMPS_OUT/RTGS_OUT:REF/BENEFICIARY/ACCOUNT (missing IFSC)
  if (!result.accountNumber) {
    const neftNoIfsc = /(?:NEFT_OUT|IMPS_OUT|RTGS_OUT|NEFT_IN|IMPS_IN|RTGS_IN):([^/\s]*)\/([^/]+)\/(\d{9,20})(?:\b|$)/i.exec(text);
    if (neftNoIfsc) {
      if (neftNoIfsc[1] && !result.transactionReference) result.transactionReference = neftNoIfsc[1].toUpperCase();
      result.beneficiary = result.beneficiary || cleanExtractedBeneficiary(neftNoIfsc[2]);
      result.accountNumber = normalizeAccountNumber(neftNoIfsc[3]);
    }
  }

  // 4b. Pattern: UPI/DR/REF/BENEFICIARY/... or IMPS/P2A/REF/BENEFICIARY/...
  if (!result.beneficiary) {
    const upiOrImps = /\b(?:UPI|IMPS)[\/\-](?:DR|CR|P2A|P2M)[\/\-][^/\-]+[\/\-]([^/\-\d][^/\-]{2,60}?)(?:[\/\-]|$)/i.exec(text);
    if (upiOrImps && !IFSC_REGEX.test(upiOrImps[1])) {
      result.beneficiary = cleanExtractedBeneficiary(upiOrImps[1]);
    }
  }

  // 4c. Pattern: BY TRANSFER / TO TRANSFER with * or / or - delimiters
  if (!result.beneficiary) {
    const transferStar = /\b(?:BY|TO)\s+TRANSFER[\s\-:]+(?:INB\s+)?(?:NEFT|IMPS|RTGS|IFT)?[\*\-\/](?:[A-Z]{4}0[A-Z0-9]{6})[\*\-\/][^\*\-\/]+[\*\-\/]([^\*\-\/\d][^\*\-\/]{2,60}?)(?:[\*\-\/]|$)/i.exec(text);
    if (transferStar) {
      result.beneficiary = cleanExtractedBeneficiary(transferStar[1]);
    }
  }

  // 5. Pattern: /IFSC/ACCOUNT or -IFSC-ACCOUNT or *IFSC*ACCOUNT
  if (!result.accountNumber && result.ifsc) {
    const afterIfsc = new RegExp(`${result.ifsc}[\\/\\-\\*\\s]+(\\d{9,20})\\b`, 'i').exec(text);
    if (afterIfsc) {
      result.accountNumber = normalizeAccountNumber(afterIfsc[1]);
    }
  }

  // 6. Pattern: explicitly labeled account number (A/C, AC NO, ACCT, ACCOUNT)
  if (!result.accountNumber && !result.maskedAccountLast4) {
    const labeledAcc = /\b(?:a\/c|ac\s*no\.?|acct\.?|account(?:\s*no\.?)?)\s*[:#\-]?\s*(\d{9,20})\b/i.exec(text);
    if (labeledAcc) {
      result.accountNumber = normalizeAccountNumber(labeledAcc[1]);
    }
  }

  // 7. Generic slash-delimited NEFT/IMPS/RTGS/IFT (e.g. NEFT/IFSC/ACCOUNT/NAME or IMPS/ACCOUNT/NAME)
  if (!result.beneficiary) {
    const slashNeft = /\b(?:NEFT|IMPS|RTGS|IFT)[\/\-]([^/\-\d][^/\-]{2,60}?)(?:[\/\-]|$)/i.exec(text);
    if (slashNeft && !IFSC_REGEX.test(slashNeft[1])) {
      result.beneficiary = cleanExtractedBeneficiary(slashNeft[1]);
    }
  }
  if (!result.beneficiary && result.ifsc) {
    const beforeIfsc = new RegExp(`([^\\/\\-\\*\\d]{3,60})[\\/\\-\\*]+${result.ifsc}`, 'i').exec(text);
    if (beforeIfsc) {
      const cleaned = cleanExtractedBeneficiary(
        beforeIfsc[1].replace(/^(?:NEFT_OUT|IMPS_OUT|RTGS_OUT|NEFT|IMPS|RTGS|UPI|TO|BY\s+TRANSFER)[:\s\/\-]*/i, ''),
      );
      if (cleaned.length >= 3) result.beneficiary = cleaned;
    }
  }
  if (!result.beneficiary && result.accountNumber) {
    const afterAcc = new RegExp(`${result.accountNumber}[\\/\\-\\*\\s]+([A-Za-z][A-Za-z .']{2,50})`, 'i').exec(text);
    if (afterAcc) {
      result.beneficiary = cleanExtractedBeneficiary(afterAcc[1]);
    }
  }

  // 8. Transaction amount. Statements print the running balance before the reference, and the
  // transaction amount after "DD-MM-YYYY -". Never fall back to the first decimal on the row, since
  // that is usually the balance.
  if (!result.amount) {
    const afterDate = /\d{2}-\d{2}-\d{4}\s*[-–]\s*([\d,]+\.\d{2})\b/.exec(text);
    if (afterDate) {
      result.amount = parseAmountValue(afterDate[1]);
    } else {
      const dashAmount = /\s[-–]\s*([\d,]+\.\d{2})\s*(?:Cr|Dr)\.?(?:\s|$)/i.exec(text);
      if (dashAmount) result.amount = parseAmountValue(dashAmount[1]);
    }
  }

  // 9. Extract explicit mobile number if labeled
  const phoneMatch = /\b(?:mob(?:ile)?|ph(?:one)?|tel)\s*[:\-]?\s*(?:\+?91[\s\-]?)?([6-9]\d{9})\b/i.exec(text);
  if (phoneMatch) {
    result.phone = phoneMatch[1];
  }

  // 10. Reconstruct clean PNB-style description (removing inline balance, txnNo, date, amount, Cr/Dr)
  let cleanDesc = text;
  if (result.txnNo) cleanDesc = cleanDesc.replace(new RegExp(`\\b${result.txnNo}\\b`, 'g'), ' ');
  if (result.transactionDate) {
    cleanDesc = cleanDesc.replace(new RegExp(result.transactionDate.replace(/[-/]/g, '[-/]'), 'g'), ' ');
  }
  cleanDesc = cleanDesc
    .replace(/\b\d{1,3}(?:,\d{2,3})*\.\d{2}\b/g, ' ')
    .replace(/\b(?:Cr|Dr)(?:\.(?!\w)|\b)/gi, ' ')
    .replace(/\s+[-–]\s+/g, ' ')
    .replace(/\s+\//g, '/')
    .replace(/\s+/g, ' ')
    .trim();
  result.cleanDescription = cleanDesc || text;

  // 11. Compute extraction confidence (0..1)
  let conf = 0;
  if (result.beneficiary) conf += 0.35;
  if (result.accountNumber) conf += 0.3;
  else if (result.maskedAccountLast4) conf += 0.15;
  if (result.ifsc) conf += 0.15;
  if (result.transactionReference || result.txnNo) conf += 0.1;
  if (result.amount > 0 || result.transactionDate) conf += 0.1;
  result.extractionConfidence = Number(Math.min(1, conf).toFixed(2));

  return result;
}

/**
 * Detect a unique known location mentioned inside raw text (word-boundary match).
 */
function detectUniqueLocationInText(rawText, knownLocations = []) {
  if (!rawText || !knownLocations.length) return '';
  const normText = ` ${normalizeLocation(rawText)} `;
  const hits = knownLocations.filter((loc) => loc.length >= 4 && normText.includes(` ${loc} `));
  return hits.length === 1 ? hits[0] : '';
}

/**
 * Build a standardized transaction match result object.
 */
function buildMatchResult({
  status,
  matchedEntry = null,
  matchingLevel,
  matchingMethod,
  confidenceScore,
  matchedAccountNumber = null,
  matchedIFSC = null,
  matchingReasons = [],
  reviewStatus,
  candidateEntries = [],
}) {
  const isExact = status === MATCH_STATUS.EXACT_MATCH && Boolean(matchedEntry);
  return {
    status,
    matchedEmployeeId: isExact ? matchedEntry.id : null,
    matchedEmployee: isExact ? matchedEntry.employee : null,
    matchingLevel,
    matchingMethod,
    confidenceScore,
    matchedAccountNumber: isExact ? matchedAccountNumber : null,
    matchedIFSC: isExact ? matchedIFSC : null,
    matchingReasons,
    reviewStatus,
    candidateEmployeeIds: candidateEntries.map((entry) => entry.id),
  };
}

/**
 * Evaluate independent supporting details for Level 3 (Name + Location + Supporting Details).
 */
function evaluateSupportingDetails(tx, entry) {
  const reasons = [];

  if (tx.maskedAccountLast4 && entry.last4 && tx.maskedAccountLast4 === entry.last4) {
    reasons.push(`Masked account last 4 digits (${tx.maskedAccountLast4}) match employee account`);
  }
  if (tx.phone && entry.phoneLast10 && tx.phone.slice(-10) === entry.phoneLast10) {
    reasons.push('Mobile number matches employee record');
  }
  if (tx.aadhaarLast4 && entry.aadhaarLast4 && tx.aadhaarLast4 === entry.aadhaarLast4) {
    reasons.push('Aadhaar last 4 digits match employee record');
  }
  if (tx.ifsc && entry.normIfsc && tx.ifsc === entry.normIfsc) {
    reasons.push(`IFSC (${tx.ifsc}) matches employee record`);
  }
  if (tx.amount > 0 && entry.wage > 0 && amountsClose(entry.wage, tx.amount, 1)) {
    reasons.push(`Transaction amount (${tx.amount}) matches employee monthly wage`);
  }

  return reasons;
}

/**
 * Find fuzzy name candidates (Level 5 — candidate generation ONLY, never auto-confirms).
 */
function findFuzzyNameCandidates(normName, index, minSimilarity = 0.78) {
  if (!normName || normName.length < 4) return [];
  const scored = [];
  for (const entry of index.records) {
    const scorePrimary = nameSimilarity(normName, entry.normName);
    const scoreHolder = entry.normHolderName ? nameSimilarity(normName, entry.normHolderName) : 0;
    const score = Math.max(scorePrimary, scoreHolder);
    if (score >= minSimilarity) {
      scored.push({ entry, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored;
}

/**
 * Scan a cleaned transaction description for an exact whole-word match of any known
 * active employee's full name (longest match first) so no employee name is missed or
 * polluted with surrounding transfer keywords / extra words.
 */
function findExactEmployeeNameInDescription(rawText, index) {
  if (!rawText || !index?.records?.length) return '';
  const cleanedNorm = normalizeName(cleanExtractedBeneficiary(rawText));
  if (!cleanedNorm) return '';
  const padded = ` ${cleanedNorm} `;

  let bestName = '';
  let bestLen = 0;

  for (const entry of index.records) {
    const candidates = [entry.normName, entry.normHolderName].filter((n) => n && n.length >= 4);
    for (const candidate of candidates) {
      if (candidate.length <= bestLen) continue;
      if (padded.includes(` ${candidate} `)) {
        bestLen = candidate.length;
        bestName = entry.displayName || candidate.toUpperCase();
      }
    }
  }

  return bestName;
}

/**
 * Strict, priority-based matching of a single bank transaction against existing DB employees.
 *
 * Accepts either a parsed transaction object or raw transaction text / fields:
 *   { beneficiary, accountNumber, ifsc, maskedAccountLast4, location, amount, phone, aadhaar, rawText }
 */
function matchBankTransaction(txInput, index) {
  const parsedFromRaw = txInput?.rawText ? parseBankTransactionText(txInput.rawText) : {};

  // Check if accountNumber field itself is masked (e.g. "To:XXXX1125")
  const rawAccountField = txInput?.accountNumber ?? '';
  const maskedFromAccountField = extractMaskedAccountLast4(rawAccountField);

  let beneficiary = String(txInput?.beneficiary ?? txInput?.employeeName ?? txInput?.name ?? parsedFromRaw.beneficiary ?? '').trim();
  if (txInput?.rawText && index?.byNormalizedName) {
    const currentNorm = normalizeName(beneficiary);
    if (!currentNorm || !index.byNormalizedName.has(currentNorm)) {
      const exactFromDesc = findExactEmployeeNameInDescription(txInput.rawText, index);
      if (exactFromDesc) {
        beneficiary = exactFromDesc;
        parsedFromRaw.beneficiary = exactFromDesc;
      }
    }
  }

  const tx = {
    rawText: String(txInput?.rawText || parsedFromRaw.rawText || ''),
    beneficiary,
    accountNumber: normalizeAccountNumber(rawAccountField) || parsedFromRaw.accountNumber || '',
    ifsc: normalizeIFSC(txInput?.ifsc ?? txInput?.ifscCode ?? txInput?.bankRoutingCode ?? parsedFromRaw.ifsc ?? ''),
    maskedAccountLast4: String(txInput?.maskedAccountLast4 || maskedFromAccountField || parsedFromRaw.maskedAccountLast4 || '').replace(/\D/g, '').slice(-4),
    location: normalizeLocation(txInput?.location ?? txInput?.locationName ?? '')
      || detectUniqueLocationInText(txInput?.rawText || '', index.knownLocations),
    amount: parseAmountValue(txInput?.amount ?? parsedFromRaw.amount ?? 0),
    phone: digitsOnly(txInput?.phone ?? txInput?.mobileNumber ?? parsedFromRaw.phone ?? ''),
    aadhaarLast4: digitsOnly(txInput?.aadhaar ?? txInput?.aadhaarNumber ?? '').slice(-4),
    isNonEmployeeHint: Boolean(txInput?.isNonEmployeeHint) || Boolean(parsedFromRaw.isNonEmployeeHint),
  };

  const normName = normalizeName(tx.beneficiary);
  const hasFullAccount = tx.accountNumber.length >= 9;

  // =========================================================================
  // LEVEL 1: Exact Bank Account Number + IFSC Match (Highest Priority)
  // =========================================================================
  if (hasFullAccount && tx.ifsc) {
    const exactBoth = index.byAccountAndIfsc.get(`${tx.accountNumber}|${tx.ifsc}`) || [];
    if (exactBoth.length === 1) {
      const winner = exactBoth[0];
      return buildMatchResult({
        status: MATCH_STATUS.EXACT_MATCH,
        matchedEntry: winner,
        matchingLevel: 1,
        matchingMethod: MATCHING_METHOD.EXACT_ACCOUNT_IFSC,
        confidenceScore: 100,
        matchedAccountNumber: winner.normAccount,
        matchedIFSC: winner.normIfsc,
        matchingReasons: [
          `Exact bank account number (${winner.normAccount}) and IFSC (${winner.normIfsc}) matched a single active employee`,
        ],
        reviewStatus: REVIEW_STATUS.CONFIRMED,
      });
    }

    if (exactBoth.length > 1) {
      return buildMatchResult({
        status: MATCH_STATUS.REVIEW_REQUIRED,
        matchingLevel: 1,
        matchingMethod: MATCHING_METHOD.EXACT_ACCOUNT_IFSC,
        confidenceScore: 60,
        matchingReasons: [
          `Multiple active employees (${exactBoth.length}) share the same bank account number and IFSC`,
        ],
        reviewStatus: REVIEW_STATUS.PENDING_REVIEW,
        candidateEntries: exactBoth,
      });
    }

    // Account matched an employee, check if IFSC conflicts vs employee IFSC missing
    const byAccOnly = index.byAccount.get(tx.accountNumber) || [];
    if (byAccOnly.length > 0) {
      const conflictingIfsc = byAccOnly.filter((entry) => entry.normIfsc && entry.normIfsc !== tx.ifsc);
      if (conflictingIfsc.length > 0) {
        // If a SINGLE active employee owns this exact full account number AND the statement
        // beneficiary name also confirms that employee, confirm at Level 2 (handles outdated/placeholder IFSCs).
        if (byAccOnly.length === 1 && beneficiaryMatchesAccountOwner(normName, byAccOnly[0])) {
          const winner = byAccOnly[0];
          return buildMatchResult({
            status: MATCH_STATUS.EXACT_MATCH,
            matchedEntry: winner,
            matchingLevel: 2,
            matchingMethod: MATCHING_METHOD.EXACT_ACCOUNT_ONLY,
            confidenceScore: 95,
            matchedAccountNumber: winner.normAccount,
            matchedIFSC: tx.ifsc,
            matchingReasons: [
              `Exact full bank account number (${winner.normAccount}) and beneficiary name matched single active employee (statement IFSC ${tx.ifsc} differs from stored IFSC ${winner.normIfsc})`,
            ],
            reviewStatus: REVIEW_STATUS.CONFIRMED,
          });
        }
        return buildMatchResult({
          status: MATCH_STATUS.REVIEW_REQUIRED,
          matchingLevel: 1,
          matchingMethod: MATCHING_METHOD.EXACT_ACCOUNT_IFSC,
          confidenceScore: 50,
          matchingReasons: [
            `Bank account number (${tx.accountNumber}) matched employee record, but IFSC (${tx.ifsc}) conflicts with stored IFSC`,
          ],
          reviewStatus: REVIEW_STATUS.PENDING_REVIEW,
          candidateEntries: byAccOnly,
        });
      }
      // Stored employee(s) have no IFSC on file — delegate to Level 2 exact account logic
      if (byAccOnly.length === 1) {
        const winner = byAccOnly[0];
        return buildMatchResult({
          status: MATCH_STATUS.EXACT_MATCH,
          matchedEntry: winner,
          matchingLevel: 2,
          matchingMethod: MATCHING_METHOD.EXACT_ACCOUNT_ONLY,
          confidenceScore: 95,
          matchedAccountNumber: winner.normAccount,
          matchedIFSC: null,
          matchingReasons: [
            `Exact bank account number (${winner.normAccount}) matched a single active employee (IFSC not stored on employee profile)`,
          ],
          reviewStatus: REVIEW_STATUS.CONFIRMED,
        });
      }
      return buildMatchResult({
        status: MATCH_STATUS.REVIEW_REQUIRED,
        matchingLevel: 2,
        matchingMethod: MATCHING_METHOD.EXACT_ACCOUNT_ONLY,
        confidenceScore: 55,
        matchingReasons: [
          `Multiple active employees (${byAccOnly.length}) share the same bank account number`,
        ],
        reviewStatus: REVIEW_STATUS.PENDING_REVIEW,
        candidateEntries: byAccOnly,
      });
    }
  }

  // =========================================================================
  // LEVEL 2: Exact Full Account Number Match (IFSC Missing)
  // =========================================================================
  if (hasFullAccount && !tx.ifsc) {
    const byAccOnly = index.byAccount.get(tx.accountNumber) || [];
    if (byAccOnly.length === 1) {
      const winner = byAccOnly[0];
      return buildMatchResult({
        status: MATCH_STATUS.EXACT_MATCH,
        matchedEntry: winner,
        matchingLevel: 2,
        matchingMethod: MATCHING_METHOD.EXACT_ACCOUNT_ONLY,
        confidenceScore: 95,
        matchedAccountNumber: winner.normAccount,
        matchedIFSC: null,
        matchingReasons: [
          `Exact full bank account number (${winner.normAccount}) matched a single active employee (IFSC missing in statement)`,
        ],
        reviewStatus: REVIEW_STATUS.CONFIRMED,
      });
    }
    if (byAccOnly.length > 1) {
      return buildMatchResult({
        status: MATCH_STATUS.REVIEW_REQUIRED,
        matchingLevel: 2,
        matchingMethod: MATCHING_METHOD.EXACT_ACCOUNT_ONLY,
        confidenceScore: 55,
        matchingReasons: [
          `Multiple active employees (${byAccOnly.length}) share the same bank account number (${tx.accountNumber})`,
        ],
        reviewStatus: REVIEW_STATUS.PENDING_REVIEW,
        candidateEntries: byAccOnly,
      });
    }
  }

  // =========================================================================
  // CONFLICT GUARD: A full bank account number was present and matched NO employee.
  // A name match must NEVER override a conflicting full bank account number!
  // =========================================================================
  if (hasFullAccount) {
    const exactNameHits = normName ? (index.byNormalizedName.get(normName) || []) : [];
    const fuzzyHits = !exactNameHits.length && normName
      ? findFuzzyNameCandidates(normName, index, 0.82).map((item) => item.entry)
      : [];
    const nameCandidates = exactNameHits.length ? exactNameHits : fuzzyHits;

    if (nameCandidates.length === 1) {
      // Unique employee name: confirm for Get All Documents even when master bank account
      // is outdated vs the statement (common after NEFT account changes).
      const winner = nameCandidates[0];
      return buildMatchResult({
        status: MATCH_STATUS.EXACT_MATCH,
        matchedEntry: winner,
        matchingLevel: 3,
        matchingMethod: MATCHING_METHOD.NAME_LOCATION_SUPPORTING,
        confidenceScore: 80,
        matchedAccountNumber: tx.accountNumber,
        matchedIFSC: tx.ifsc || winner.normIfsc || null,
        matchingReasons: [
          `Unique employee name ("${normName}") matched; statement account (${tx.accountNumber}) differs from master account — confirmed for location documents`,
        ],
        reviewStatus: REVIEW_STATUS.CONFIRMED,
        candidateEntries: nameCandidates,
      });
    }

    if (nameCandidates.length > 1) {
      return buildMatchResult({
        status: MATCH_STATUS.REVIEW_REQUIRED,
        matchingLevel: 2,
        matchingMethod: MATCHING_METHOD.EXACT_ACCOUNT_ONLY,
        confidenceScore: 30,
        matchingReasons: [
          `Full bank account number (${tx.accountNumber}) does not match any employee account, but name matches ${nameCandidates.length} employee(s) — name cannot override conflicting account number`,
        ],
        reviewStatus: REVIEW_STATUS.PENDING_REVIEW,
        candidateEntries: nameCandidates,
      });
    }

    if (tx.isNonEmployeeHint) {
      return buildMatchResult({
        status: MATCH_STATUS.NON_EMPLOYEE_TRANSACTION,
        matchingLevel: 6,
        matchingMethod: MATCHING_METHOD.NON_EMPLOYEE,
        confidenceScore: 0,
        matchingReasons: ['Transaction identified as a non-employee bank transaction'],
        reviewStatus: REVIEW_STATUS.IGNORED_NON_EMPLOYEE,
      });
    }

    return buildMatchResult({
      status: MATCH_STATUS.UNMATCHED,
      matchingLevel: 6,
      matchingMethod: MATCHING_METHOD.UNMATCHED,
      confidenceScore: 0,
      matchingReasons: [`Full bank account number (${tx.accountNumber}) did not match any active employee`],
      reviewStatus: REVIEW_STATUS.UNMATCHED,
    });
  }

  // =========================================================================
  // Non-employee check (when no full employee account is present)
  // =========================================================================
  if (tx.isNonEmployeeHint) {
    return buildMatchResult({
      status: MATCH_STATUS.NON_EMPLOYEE_TRANSACTION,
      matchingLevel: 6,
      matchingMethod: MATCHING_METHOD.NON_EMPLOYEE,
      confidenceScore: 0,
      matchingReasons: ['Transaction matches non-employee bank fee/charge/system pattern'],
      reviewStatus: REVIEW_STATUS.IGNORED_NON_EMPLOYEE,
    });
  }

  // If beneficiary wasn't explicitly delimited in rawText, check if an exact normalized
  // employee name appears as a whole phrase in rawText (still subject to strict Level 3 rules).
  let effectiveNormName = normName;
  if (!effectiveNormName && tx.rawText) {
    const normRaw = ` ${normalizeName(tx.rawText)} `;
    const matchedNames = [];
    for (const candidateNormName of index.byNormalizedName.keys()) {
      if (candidateNormName.length >= 5 && normRaw.includes(` ${candidateNormName} `)) {
        matchedNames.push(candidateNormName);
      }
    }
    if (matchedNames.length === 1) {
      effectiveNormName = matchedNames[0];
    }
  }

  // =========================================================================
  // LEVEL 3: Normalized Name + Reliable Location + Supporting Details
  // (Only when full bank account information is unavailable)
  // =========================================================================
  if (effectiveNormName) {
    const exactNameCandidates = index.byNormalizedName.get(effectiveNormName) || [];
    if (exactNameCandidates.length > 0) {
      // Narrow by reliable location if provided
      const locationFiltered = tx.location
        ? exactNameCandidates.filter((entry) => entry.normLocation && entry.normLocation === tx.location)
        : [];

      if (locationFiltered.length > 0) {
        // Check independent supporting evidence for each location-matched candidate
        const supported = locationFiltered
          .map((entry) => ({ entry, reasons: evaluateSupportingDetails(tx, entry) }))
          .filter((item) => item.reasons.length > 0);

        if (supported.length === 1) {
          const { entry: winner, reasons } = supported[0];
          return buildMatchResult({
            status: MATCH_STATUS.EXACT_MATCH,
            matchedEntry: winner,
            matchingLevel: 3,
            matchingMethod: MATCHING_METHOD.NAME_LOCATION_SUPPORTING,
            confidenceScore: 85,
            matchedAccountNumber: winner.normAccount || null,
            matchedIFSC: winner.normIfsc || null,
            matchingReasons: [
              `Normalized name ("${effectiveNormName}") and location ("${tx.location}") uniquely matched employee with supporting evidence`,
              ...reasons,
            ],
            reviewStatus: REVIEW_STATUS.CONFIRMED,
          });
        }

        return buildMatchResult({
          status: MATCH_STATUS.REVIEW_REQUIRED,
          matchingLevel: 3,
          matchingMethod: MATCHING_METHOD.NAME_LOCATION_SUPPORTING,
          confidenceScore: supported.length > 1 ? 65 : 55,
          matchingReasons: [
            supported.length > 1
              ? `Multiple employees matched name ("${effectiveNormName}"), location ("${tx.location}"), and supporting details`
              : `Name ("${effectiveNormName}") and location ("${tx.location}") matched, but independent supporting evidence is missing`,
          ],
          reviewStatus: REVIEW_STATUS.PENDING_REVIEW,
          candidateEntries: supported.length > 1 ? supported.map((item) => item.entry) : locationFiltered,
        });
      }

      // Unique name + supporting wage/IFSC/phone — confirm without location text on the statement.
      if (exactNameCandidates.length === 1) {
        const winner = exactNameCandidates[0];
        const support = evaluateSupportingDetails(tx, winner);
        if (support.length > 0) {
          return buildMatchResult({
            status: MATCH_STATUS.EXACT_MATCH,
            matchedEntry: winner,
            matchingLevel: 3,
            matchingMethod: MATCHING_METHOD.NAME_LOCATION_SUPPORTING,
            confidenceScore: 82,
            matchedAccountNumber: winner.normAccount || null,
            matchedIFSC: winner.normIfsc || tx.ifsc || null,
            matchingReasons: [
              `Unique normalized name ("${effectiveNormName}") matched with supporting evidence`,
              ...support,
            ],
            reviewStatus: REVIEW_STATUS.CONFIRMED,
          });
        }
      }

      // Name-only match (no reliable location or location did not match)
      const reasons = [
        exactNameCandidates.length > 1
          ? `Multiple employees (${exactNameCandidates.length}) share normalized name "${effectiveNormName}" and reliable location/account confirmation is missing`
          : `Name-only match ("${effectiveNormName}") without full bank account or reliable location + supporting details cannot be auto-confirmed`,
      ];
      return buildMatchResult({
        status: MATCH_STATUS.REVIEW_REQUIRED,
        matchingLevel: 3,
        matchingMethod: MATCHING_METHOD.NAME_LOCATION_SUPPORTING,
        confidenceScore: exactNameCandidates.length === 1 ? 45 : 35,
        matchingReasons: reasons,
        reviewStatus: REVIEW_STATUS.PENDING_REVIEW,
        candidateEntries: exactNameCandidates,
      });
    }
  }

  // =========================================================================
  // LEVEL 4: Partial / Masked Account Number (REVIEW_REQUIRED only)
  // =========================================================================
  if (tx.maskedAccountLast4) {
    const maskedCandidates = index.byLast4.get(tx.maskedAccountLast4) || [];
    if (maskedCandidates.length > 0) {
      return buildMatchResult({
        status: MATCH_STATUS.REVIEW_REQUIRED,
        matchingLevel: 4,
        matchingMethod: MATCHING_METHOD.MASKED_ACCOUNT_REVIEW,
        confidenceScore: maskedCandidates.length === 1 ? 50 : 35,
        matchingReasons: [
          `Masked account ending in ${tx.maskedAccountLast4} matched ${maskedCandidates.length} employee(s) — last 4 digits alone cannot auto-confirm`,
        ],
        reviewStatus: REVIEW_STATUS.PENDING_REVIEW,
        candidateEntries: maskedCandidates,
      });
    }
  }

  // =========================================================================
  // LEVEL 5: Fuzzy Name Matching (Candidate only — NEVER auto-confirms)
  // =========================================================================
  if (normName && !tx.isNonEmployeeHint) {
    const fuzzyScored = findFuzzyNameCandidates(normName, index, 0.78);
    if (fuzzyScored.length > 0) {
      const topScore = Math.round(fuzzyScored[0].score * 65);
      return buildMatchResult({
        status: MATCH_STATUS.REVIEW_REQUIRED,
        matchingLevel: 5,
        matchingMethod: MATCHING_METHOD.FUZZY_NAME_CANDIDATE,
        confidenceScore: topScore,
        matchingReasons: [
          `Fuzzy name match for "${normName}" generated ${fuzzyScored.length} candidate(s) (best similarity ${Math.round(fuzzyScored[0].score * 100)}%) — manual review required`,
        ],
        reviewStatus: REVIEW_STATUS.PENDING_REVIEW,
        candidateEntries: fuzzyScored.map((item) => item.entry),
      });
    }
  }

  // =========================================================================
  // LEVEL 6: Non-Employee Transaction or Unmatched
  // =========================================================================
  if (tx.isNonEmployeeHint) {
    return buildMatchResult({
      status: MATCH_STATUS.NON_EMPLOYEE_TRANSACTION,
      matchingLevel: 6,
      matchingMethod: MATCHING_METHOD.NON_EMPLOYEE,
      confidenceScore: 0,
      matchingReasons: ['Transaction identified as a non-employee bank transaction'],
      reviewStatus: REVIEW_STATUS.IGNORED_NON_EMPLOYEE,
    });
  }

  return buildMatchResult({
    status: MATCH_STATUS.UNMATCHED,
    matchingLevel: 6,
    matchingMethod: MATCHING_METHOD.UNMATCHED,
    confidenceScore: 0,
    matchingReasons: ['No matching active employee found'],
    reviewStatus: REVIEW_STATUS.UNMATCHED,
  });
}

// ============================================================================
// PDF TRANSACTION ROW GROUPING & FULL-ROW BOUNDING BOX CALCULATION
// ============================================================================

/**
 * Group raw PDF text items into visual horizontal lines sorted top-to-bottom.
 */
function groupItemsIntoLines(items = [], lineTolerance = 3.5) {
  if (!items.length) return [];

  const sorted = [...items]
    .filter((item) => item && String(item.str || '').trim())
    .sort((a, b) => {
      const dy = (Number(b.y) || 0) - (Number(a.y) || 0);
      if (Math.abs(dy) > lineTolerance) return dy;
      return (Number(a.x) || 0) - (Number(b.x) || 0);
    });

  const lines = [];
  for (const item of sorted) {
    const y = Number(item.y) || 0;
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - y) <= lineTolerance) {
      last.items.push(item);
      // Keep running average y for stability
      last.y = last.items.reduce((sum, entry) => sum + (Number(entry.y) || 0), 0) / last.items.length;
    } else {
      lines.push({ y, items: [item] });
    }
  }

  return lines.map((line) => {
    line.items.sort((a, b) => (Number(a.x) || 0) - (Number(b.x) || 0));
    const minX = Math.min(...line.items.map((item) => Number(item.x) || 0));
    const maxX = Math.max(...line.items.map((item) => (Number(item.x) || 0) + Math.max(Number(item.width) || 0, 4)));
    const minY = Math.min(...line.items.map((item) => Number(item.y) || 0));
    const maxY = Math.max(...line.items.map((item) => (Number(item.y) || 0) + Math.max(Number(item.height) || 10, 8)));
    const text = line.items.map((item) => String(item.str || '').trim()).filter(Boolean).join(' ');
    return {
      y: line.y,
      minX,
      maxX,
      minY,
      maxY,
      text,
      items: line.items,
    };
  });
}

function isHeaderOrFooterLine(lineText) {
  const trimmed = String(lineText || '').trim();
  if (!trimmed) return true;
  return HEADER_FOOTER_REGEX.test(trimmed);
}

/**
 * Compute a complete transaction row bounding box covering ALL wrapped lines
 * and full horizontal span (description -> details -> amount) without bleeding
 * into adjacent rows.
 */
function computeFullRowBoundingBox(rowLines, {
  pageWidth = 595,
  pageHeight = 842,
  tableLeft = null,
  tableRight = null,
  prevRowMinY = null,
  nextRowMaxY = null,
  padX = 4,
  padY = 2.5,
} = {}) {
  const allItems = rowLines.flatMap((line) => line.items || []);
  if (!allItems.length) return null;

  const minX = Math.min(...allItems.map((item) => Number(item.x) || 0));
  const maxX = Math.max(...allItems.map((item) => (Number(item.x) || 0) + Math.max(Number(item.width) || 0, 4)));
  const minY = Math.min(...allItems.map((item) => Number(item.y) || 0));
  const maxY = Math.max(...allItems.map((item) => (Number(item.y) || 0) + Math.max(Number(item.height) || 10, 8)));

  const leftEdge = Number.isFinite(tableLeft) ? Math.min(minX, tableLeft) : minX;
  const rightEdge = Number.isFinite(tableRight) ? Math.max(maxX, tableRight) : maxX;

  const x = Math.max(4, leftEdge - padX);
  const right = Math.min(pageWidth - 4, rightEdge + padX);

  let bottom = Math.max(0, minY - padY);
  let top = Math.min(pageHeight, maxY + padY);

  // Prevent vertical overlap with the row directly above or below
  if (Number.isFinite(prevRowMinY) && top > prevRowMinY - 0.5) {
    top = Math.max(maxY, (maxY + prevRowMinY) / 2);
  }
  if (Number.isFinite(nextRowMaxY) && bottom < nextRowMaxY + 0.5) {
    bottom = Math.min(minY, (minY + nextRowMaxY) / 2);
  }

  return {
    x,
    y: bottom,
    width: Math.max(right - x, 24),
    height: Math.max(top - bottom, 12),
  };
}

/**
 * Extract grouped multi-line transaction rows and full-row bounding boxes from one PDF page.
 */
function extractTransactionRowsFromPage(pageInput, {
  pageIndex = 0,
  pageWidth = 595,
  pageHeight = 842,
} = {}) {
  const items = pageInput?.items || [];
  const lines = groupItemsIntoLines(items);
  if (!lines.length) return [];

  const hasDateRows = lines.some((line) => DATE_START_REGEX.test(line.text));
  const grouped = [];
  let current = null;

  const flushCurrent = () => {
    if (current && current.lines.length) {
      grouped.push(current);
    }
    current = null;
  };

  for (const line of lines) {
    if (isHeaderOrFooterLine(line.text)) {
      flushCurrent();
      continue;
    }

    const startsWithDate = DATE_START_REGEX.test(line.text);
    const hasTxMarker = TX_MARKER_REGEX.test(line.text);

    if (startsWithDate) {
      flushCurrent();
      current = { lines: [line], hasTxMarker };
      continue;
    }

    if (hasTxMarker) {
      if (!current) {
        current = { lines: [line], hasTxMarker: true };
        continue;
      }
      // If current row already has a transaction marker (e.g. another NEFT_OUT), start a new row
      if (current.hasTxMarker) {
        flushCurrent();
        current = { lines: [line], hasTxMarker: true };
        continue;
      }
      // Otherwise attach to the date-only header line of the same transaction
      current.lines.push(line);
      current.hasTxMarker = true;
      continue;
    }

    // Continuation line of an active transaction (wrapped description, IFSC, account number)
    if (current) {
      const prevLine = current.lines[current.lines.length - 1];
      const verticalGap = prevLine.minY - line.maxY;
      // Guard against attaching distant footer text separated by a huge vertical gap
      if (verticalGap <= 28) {
        current.lines.push(line);
        continue;
      }
      flushCurrent();
    }

    // Fallback for bank PDFs without dates or standard markers (e.g. plain statement lines with amounts)
    if (!hasDateRows && /\b\d{1,3}(?:,\d{2,3})*\.\d{2}\b/.test(line.text)) {
      current = { lines: [line], hasTxMarker: false };
    }
  }
  flushCurrent();

  if (!grouped.length) return [];

  // Compute consistent table horizontal bounds across all transaction rows on this page
  const allRowMinXs = grouped.map((row) => Math.min(...row.lines.map((l) => l.minX)));
  const allRowMaxXs = grouped.map((row) => Math.max(...row.lines.map((l) => l.maxX)));
  const tableLeft = Math.min(...allRowMinXs);
  const tableRight = Math.max(...allRowMaxXs);

  return grouped.map((row, idx) => {
    const prevRow = idx > 0 ? grouped[idx - 1] : null;
    const nextRow = idx + 1 < grouped.length ? grouped[idx + 1] : null;
    const prevRowMinY = prevRow ? Math.min(...prevRow.lines.map((l) => l.minY)) : null;
    const nextRowMaxY = nextRow ? Math.max(...nextRow.lines.map((l) => l.maxY)) : null;

    const rawText = row.lines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
    const parsed = parseBankTransactionText(rawText);
    const bbox = computeFullRowBoundingBox(row.lines, {
      pageWidth,
      pageHeight,
      tableLeft,
      tableRight,
      prevRowMinY,
      nextRowMaxY,
    });

    return {
      pageIndex,
      rowIndex: idx,
      lines: row.lines,
      items: row.lines.flatMap((l) => l.items),
      rawText,
      parsed,
      bbox,
    };
  });
}

/**
 * Process an entire bank statement page:
 * 1) Extract complete multi-line transaction rows + full-row bounding boxes
 * 2) Match each transaction row with strict priority rules
 * 3) Separate EXACT_MATCH / REVIEW_REQUIRED / UNMATCHED / NON_EMPLOYEE_TRANSACTION
 * 4) Produce highlight rects ONLY for EXACT_MATCH rows
 */
function matchBankStatementPage(pageInput, index, {
  pageIndex = 0,
  pageWidth = 595,
  pageHeight = 842,
} = {}) {
  const rows = extractTransactionRowsFromPage(pageInput, { pageIndex, pageWidth, pageHeight });
  const results = [];
  const exactMatches = [];
  const reviewRequired = [];
  const unmatched = [];
  const nonEmployee = [];

  for (const row of rows) {
    const exactDescName = findExactEmployeeNameInDescription(row.rawText, index);
    const currentNorm = normalizeName(row.parsed?.beneficiary || '');
    const parsed = {
      ...row.parsed,
      beneficiary: (exactDescName && (!currentNorm || !index?.byNormalizedName?.has(currentNorm)))
        ? exactDescName
        : (row.parsed?.beneficiary || ''),
    };

    const match = matchBankTransaction({
      ...parsed,
      rawText: row.rawText,
    }, index);

    if (match.status === MATCH_STATUS.EXACT_MATCH && match.matchedEmployeeName) {
      parsed.beneficiary = match.matchedEmployeeName;
    }

    const record = {
      pageIndex,
      rowIndex: row.rowIndex,
      rawText: row.rawText,
      parsed,
      bbox: row.bbox,
      shouldHighlight: match.status === MATCH_STATUS.EXACT_MATCH && Boolean(row.bbox),
      ...match,
    };

    results.push(record);
    if (match.status === MATCH_STATUS.EXACT_MATCH) exactMatches.push(record);
    else if (match.status === MATCH_STATUS.REVIEW_REQUIRED) reviewRequired.push(record);
    else if (match.status === MATCH_STATUS.NON_EMPLOYEE_TRANSACTION) nonEmployee.push(record);
    else unmatched.push(record);
  }

  return {
    pageIndex,
    transactions: results,
    exactMatches,
    reviewRequired,
    unmatched,
    nonEmployee,
    highlightRects: exactMatches.filter((r) => r.bbox).map((r) => r.bbox),
  };
}

/**
 * Convenience helper: get full-row highlight bounding boxes for a specific subset
 * of confirmed employees on a bank statement page (used by location-split PDFs).
 */
function highlightRectsForBankStatementPage(pageInput, allowedEmployees, indexOrOptions = {}) {
  const isIndex = indexOrOptions && indexOrOptions.byAccount instanceof Map;
  const index = isIndex
    ? indexOrOptions
    : buildBankEmployeeIndex(allowedEmployees || [], indexOrOptions);
  const allowedIds = new Set((allowedEmployees || []).map((emp) => String(emp._id || emp.id || '')));

  const pageResult = matchBankStatementPage(pageInput, index, {
    pageIndex: indexOrOptions.pageIndex || 0,
    pageWidth: indexOrOptions.pageWidth || 595,
    pageHeight: indexOrOptions.pageHeight || 842,
  });

  return pageResult.exactMatches
    .filter((tx) => tx.bbox && allowedIds.has(tx.matchedEmployeeId))
    .map((tx) => tx.bbox);
}

module.exports = {
  MATCH_STATUS,
  REVIEW_STATUS,
  MATCHING_METHOD,
  normalizeAccountNumber,
  normalizeIFSC,
  normalizeName,
  normalizeLocation,
  extractMaskedAccountLast4,
  parseBankStatementHeader,
  normalizePnbBranchFields,
  parseBankTransactionText,
  buildBankEmployeeIndex,
  matchBankTransaction,
  groupItemsIntoLines,
  computeFullRowBoundingBox,
  extractTransactionRowsFromPage,
  matchBankStatementPage,
  highlightRectsForBankStatementPage,
  nameSimilarity,
};
