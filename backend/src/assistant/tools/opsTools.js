const { listDocumentLocations, listDocumentBatches, createDocumentBatch } = require('../../services/bankInvoiceService');
const { calculateBankPayments, setOvertimeHours } = require('../../services/payrollService');
const { getDashboardSummary } = require('../../services/dashboardService');
const { listStatutoryDocuments } = require('../../services/statutoryDocumentService');
const { getLocationById, getOrganizationById, getEmployeeById, getLocationsByOrganizationId } = require('../engine/entityIndex');
const { ensureLocationLabel } = require('./locationTools');
const { ensureEmployeeLabel } = require('./employeeTools');
const { currentMonthInTimeZone, currentDateInTimeZone } = require('../engine/normalize');

const WRITE_OPS = new Set([
  'set_overtime',
  'create_bank_invoice_batch',
  'create_payroll_run_batch',
]);

const STATUTORY_DOC_TYPES = [
  'bank_statement',
  'epf_ecr',
  'esic',
  'payment_confirmation_receipt',
  'pf_provisional_challan',
  'esic_transaction_details',
  'esic_transaction_details_2',
];

function isWriteOpsIntent(intent) {
  return WRITE_OPS.has(intent);
}

function extractHours(text, slots = {}) {
  if (slots.hours !== undefined && slots.hours !== null && slots.hours !== '') {
    const n = Number(slots.hours);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  const match = String(text || '').match(/(\d+(?:\.\d{1,2})?)\s*(?:hours?|hrs?|hr\b|घंटे|घंटा)/i)
    || String(text || '').match(/(?:overtime|ओवरटाइम|ot)\s*(?:of|=|:)?\s*(\d+(?:\.\d{1,2})?)/i)
    || String(text || '').match(/(\d+(?:\.\d{1,2})?)\s*(?:का|ki|ke)?\s*(?:overtime|ओवरटाइम|ot)/i);
  if (match) return Number(match[1]);
  return null;
}

function detectStatutoryDocType(text = '', slots = {}) {
  if (slots.docType && STATUTORY_DOC_TYPES.includes(slots.docType)) return slots.docType;
  const value = String(text || '').toLowerCase();
  if (/payment\s*confirm|payment\s*receipt|पेमेंट\s*रिसीट/.test(value)) return 'payment_confirmation_receipt';
  if (/pf\s*provisional|provisional\s*challan|pf\s*challan|पीएफ\s*चालान/.test(value)) return 'pf_provisional_challan';
  if (/esic\s*transaction\s*details?\s*2|esic\s*txn\s*2/.test(value)) return 'esic_transaction_details_2';
  if (/esic\s*transaction|esic\s*txn|esic\s*details/.test(value)) return 'esic_transaction_details';
  if (/\bepf\b|\becr\b|ईपीएफ|ईसीआर/.test(value)) return 'epf_ecr';
  if (/\besic\b|ईएसआईसी|esi\b/.test(value)) return 'esic';
  if (/bank\s*statement|बैंक\s*स्टेटमेंट/.test(value)) return 'bank_statement';
  return null;
}

async function resolveLocationIds(slots = {}) {
  let organizationId = slots.organizationId || null;
  let locationId = slots.locationId || null;
  let locationIds = Array.isArray(slots.locationIds) ? slots.locationIds.filter(Boolean) : [];

  if (!organizationId && locationId) {
    organizationId = (await getLocationById(locationId))?.organizationId || null;
  }
  if (organizationId && !locationId && !locationIds.length && slots.locationScope === 'all_in_org') {
    const locs = await getLocationsByOrganizationId(organizationId, { status: 'active' });
    locationIds = locs.map((item) => item.id);
  }
  if (!locationId && locationIds.length === 1) {
    locationId = locationIds[0];
    locationIds = [];
  }
  const ids = locationIds.length ? locationIds : (locationId ? [locationId] : []);
  return { organizationId, locationId, locationIds: ids };
}

async function countPendingBankLocations(user, slots = {}, language = 'hi-IN', timeZone = 'Asia/Kolkata') {
  const month = slots.month || currentMonthInTimeZone(timeZone);
  const data = await listDocumentLocations(user, { month }, 'bank');
  const pending = data.organizations.flatMap((org) => (
    org.locations
      .filter((loc) => loc.status === 'pending' && loc.employees > 0)
      .map((loc) => ({
        locationId: loc.locationId,
        locationName: loc.locationName,
        organizationName: org.organizationName,
        employees: loc.employees,
        total: loc.total,
        missingBankDetails: loc.missingBankDetails,
      }))
  ));
  const printed = data.summary?.printed ?? 0;
  const lines = pending.slice(0, 40).map((item, index) => (
    `${index + 1}. ${item.locationName} (${item.organizationName}) — ${item.employees} emp · ₹${item.total}${item.missingBankDetails ? ` · missing bank: ${item.missingBankDetails}` : ''}`
  ));
  const more = pending.length > 40 ? `\n… +${pending.length - 40} more` : '';
  if (!pending.length) {
    return {
      ok: true,
      reply: language.startsWith('hi')
        ? `${month} में कोई pending bank invoice location नहीं है${printed ? ` (printed: ${printed})` : ''}।`
        : `No pending bank invoice locations for ${month}${printed ? ` (${printed} already printed)` : ''}.`,
      data: { month, pending: 0, printed, locations: [] },
      source: 'data',
      slots: { month, intent: 'count_bank_invoice_locations' },
    };
  }
  return {
    ok: true,
    reply: language.startsWith('hi')
      ? `${month} — Pending bank invoice locations: ${pending.length}${printed ? ` · Printed: ${printed}` : ''}\n${lines.join('\n')}${more}`
      : `${month} — Pending bank invoice locations: ${pending.length}${printed ? ` · Printed: ${printed}` : ''}\n${lines.join('\n')}${more}`,
    data: { month, pending: pending.length, printed, locations: pending, summary: data.summary },
    source: 'data',
    slots: { month, intent: 'count_bank_invoice_locations' },
  };
}

async function summarizeBankPayments(user, slots = {}, language = 'hi-IN', timeZone = 'Asia/Kolkata') {
  const month = slots.month || currentMonthInTimeZone(timeZone);
  const { organizationId, locationId, locationIds } = await resolveLocationIds(slots);
  const payments = await calculateBankPayments(user, {
    month,
    organizationId: organizationId || undefined,
    locationId: locationId || undefined,
    locationIds: locationIds.length > 1 ? locationIds : undefined,
  });
  const rows = payments.rows || [];
  const missing = rows.filter((row) => row.missingBankDetails).length;
  const total = rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  const scope = locationId
    ? (await ensureLocationLabel(locationId))
    : (organizationId
      ? ((await getOrganizationById(organizationId))?.organizationName || 'organization')
      : (language.startsWith('hi') ? 'सभी locations' : 'all locations'));
  const sample = rows
    .filter((row) => row.missingBankDetails)
    .slice(0, 8)
    .map((row, index) => `${index + 1}. ${row.employeeName || row.name} — missing bank`);
  return {
    ok: true,
    reply: [
      `Bank payments — ${scope} — ${month}`,
      `Employees: ${rows.length}`,
      `Total: ₹${total.toFixed(2)}`,
      `Missing bank details: ${missing}`,
      ...(sample.length ? ['', ...sample] : []),
    ].join('\n'),
    data: { month, employees: rows.length, total, missing, rows: rows.slice(0, 50) },
    source: 'data',
    slots: { month, organizationId, locationId: locationId || null, locationIds: locationIds.length > 1 ? locationIds : null },
  };
}

async function dashboardSummaryReply(user, slots = {}, language = 'hi-IN', timeZone = 'Asia/Kolkata') {
  const summary = await getDashboardSummary(user, { timeZone, ...slots });
  const t = summary.totals || {};
  const today = summary.today || {};
  const period = summary.period || {};
  const wages = Array.isArray(period.wages)
    ? period.wages.map((row) => `${row.currency}: ${row.total}`).join(', ')
    : '';
  return {
    ok: true,
    reply: [
      language.startsWith('hi') ? `Dashboard summary (${summary.date})` : `Dashboard summary (${summary.date})`,
      `Organizations: ${t.organizations ?? '—'}`,
      `Locations: ${t.locations ?? 0} (active ${t.activeLocations ?? 0})`,
      `Employees: ${t.employees ?? 0} (active ${t.activeEmployees ?? 0})`,
      t.unassignedEmployees != null ? `Unassigned employees: ${t.unassignedEmployees}` : null,
      `Today — present: ${today.present || 0}, absent: ${today.absent || 0}, not marked: ${today.notMarked || 0}`,
      `Period ${period.fromDate} → ${period.toDate} — attendance rate: ${period.attendanceRate ?? '—'}%`,
      wages ? `Payroll wages: ${wages}` : null,
    ].filter(Boolean).join('\n'),
    data: summary,
    source: 'data',
    slots: { intent: 'dashboard_summary' },
  };
}

async function listStatutoryReply(slots = {}, language = 'hi-IN', timeZone = 'Asia/Kolkata', rawText = '') {
  const month = slots.month || currentMonthInTimeZone(timeZone);
  const docType = detectStatutoryDocType(rawText, slots);
  const { organizationId, locationId } = await resolveLocationIds(slots);
  const data = await listStatutoryDocuments({
    month,
    docType: docType || undefined,
    organizationId: organizationId || undefined,
    locationId: locationId || undefined,
  });
  const docs = data.documents || [];
  const sources = data.sources || [];
  if (!docs.length && !sources.length) {
    return {
      ok: true,
      reply: language.startsWith('hi')
        ? `${month}${docType ? ` · ${docType}` : ''} के लिए कोई statutory document नहीं मिला।`
        : `No statutory documents found for ${month}${docType ? ` · ${docType}` : ''}.`,
      data: { month, docType, documents: [], sources: [] },
      source: 'data',
    };
  }
  const lines = docs.slice(0, 30).map((doc, index) => (
    `${index + 1}. ${doc.locationName} · ${doc.docType} · ${doc.pageCount || 0} pages · ${doc.matchedEmployeeCount || 0} emp`
  ));
  const sourceLines = sources.slice(0, 10).map((src, index) => (
    `S${index + 1}. ${src.docType} · ${src.fileName} · ${src.locationCount || 0} locations`
  ));
  return {
    ok: true,
    reply: [
      `Statutory documents — ${month}${docType ? ` · ${docType}` : ''}`,
      `Location files: ${docs.length} · Sources: ${sources.length}`,
      ...lines,
      ...(docs.length > 30 ? [`… +${docs.length - 30} more`] : []),
      ...(sourceLines.length ? ['', 'Sources:', ...sourceLines] : []),
    ].join('\n'),
    data: { month, docType, documents: docs, sources },
    source: 'data',
    slots: { month, organizationId, locationId, docType },
  };
}

async function buildStatutoryDownloadPlan(slots = {}, language = 'hi-IN', timeZone = 'Asia/Kolkata', rawText = '') {
  const month = slots.month || currentMonthInTimeZone(timeZone);
  const docType = detectStatutoryDocType(rawText, slots);
  if (!docType) {
    return {
      ok: false,
      reply: language.startsWith('hi')
        ? 'कौन सा statutory document? ESIC, EPF ECR, bank statement, PF challan, या payment receipt।'
        : 'Which statutory document? ESIC, EPF ECR, bank statement, PF challan, or payment receipt.',
      source: 'validation',
    };
  }
  const { organizationId, locationId, locationIds } = await resolveLocationIds(slots);
  if (!organizationId || (!locationId && locationIds.length !== 1)) {
    return {
      ok: false,
      reply: language.startsWith('hi')
        ? 'Statutory download के लिए organization और एक location चाहिए।'
        : 'Statutory download needs organization and one location.',
      source: 'validation',
    };
  }
  const locId = locationId || locationIds[0];
  const loc = await getLocationById(locId);
  const title = `${docType} — ${loc?.name || loc?.workName || ''} — ${month}`;
  return {
    ok: true,
    reply: language.startsWith('hi')
      ? `${title} तैयार है। PDF download करें।`
      : `${title} is ready. Download the PDF.`,
    document: {
      type: 'statutory_document',
      format: 'pdf',
      month,
      organizationId,
      locationId: locId,
      locationIds: null,
      employeeIds: null,
      docType,
      title,
    },
    source: 'plan',
    slots: { month, organizationId, locationId: locId, docType, intent: 'download_statutory' },
  };
}

async function listBatchesReply(user, kind, slots = {}, language = 'hi-IN', timeZone = 'Asia/Kolkata') {
  const month = slots.month || currentMonthInTimeZone(timeZone);
  const data = await listDocumentBatches(user, { month }, kind);
  const batches = data.batches || [];
  if (!batches.length) {
    return {
      ok: true,
      reply: language.startsWith('hi')
        ? `${month} में कोई ${kind === 'payroll' ? 'payroll run' : 'bank invoice'} batch नहीं है।`
        : `No ${kind === 'payroll' ? 'payroll run' : 'bank invoice'} batches for ${month}.`,
      data: { month, batches: [] },
      source: 'data',
    };
  }
  const lines = batches.slice(0, 20).map((batch, index) => {
    const locs = (batch.locations || []).map((item) => item.locationName).filter(Boolean).slice(0, 3).join(', ');
    return `${index + 1}. ${batch.reference || batch.id} · ${batch.employees || 0} emp · ₹${batch.total || 0}${locs ? ` · ${locs}` : ''}`;
  });
  return {
    ok: true,
    reply: `${kind === 'payroll' ? 'Payroll runs' : 'Bank invoice batches'} — ${month}\n${lines.join('\n')}`,
    data: { month, batches },
    source: 'data',
    slots: { month, intent: kind === 'payroll' ? 'list_payroll_batches' : 'list_bank_batches' },
  };
}

function buildOvertimePending({ organizationId, locationId, employeeId, month, hours }) {
  return {
    toolName: 'set_overtime',
    payload: { organizationId, locationId, employeeId, month, hours },
  };
}

async function summarizeOvertimeAction(payload, language = 'hi-IN') {
  const name = await ensureEmployeeLabel(payload.employeeId);
  const locationName = await ensureLocationLabel(payload.locationId);
  if (payload.hours === 0) {
    return language.startsWith('hi')
      ? `${name} (${locationName}) का ${payload.month} overtime clear होगा। Confirm करें।`
      : `Clear overtime for ${name} (${locationName}) in ${payload.month}. Confirm.`;
  }
  return language.startsWith('hi')
    ? `${name} (${locationName}) का ${payload.month} overtime ${payload.hours} hours set होगा। Confirm करें।`
    : `Set overtime for ${name} (${locationName}) to ${payload.hours} hours in ${payload.month}. Confirm.`;
}

async function executeOvertimeAction(user, payload, timeZone = 'Asia/Kolkata') {
  const result = await setOvertimeHours(user, { ...payload, timeZone });
  const name = await ensureEmployeeLabel(payload.employeeId);
  return {
    ok: true,
    reply: result.hours === 0
      ? `Overtime cleared: ${name} · ${payload.month}`
      : `Overtime saved: ${name} · ${payload.month} · ${result.hours} hours`,
    data: result,
    source: 'tool',
    execution: { status: 'completed', verified: true },
  };
}

function buildBankBatchPending({ month, locationIds, letterDate, format, skipMissing }) {
  return {
    toolName: 'create_bank_invoice_batch',
    payload: {
      month,
      locationIds,
      letterDate,
      format: format || 'pdf',
      skipMissing: skipMissing !== false,
      referenceNumber: '',
      chequeNumber: '',
    },
  };
}

async function summarizeBankBatchAction(payload, language = 'hi-IN') {
  const names = [];
  for (const id of (payload.locationIds || []).slice(0, 5)) {
    names.push(await ensureLocationLabel(id));
  }
  const extra = (payload.locationIds || []).length > 5
    ? ` +${payload.locationIds.length - 5}`
    : '';
  return language.startsWith('hi')
    ? `${payload.month} का bank invoice batch बनेगा (${names.join(', ')}${extra}) — locations printed mark होंगी। Confirm करें।`
    : `Create bank invoice batch for ${payload.month} (${names.join(', ')}${extra}) and mark locations printed. Confirm.`;
}

async function executeBankBatchAction(user, payload) {
  const result = await createDocumentBatch(user, payload, 'bank');
  const batch = result.batch;
  return {
    ok: true,
    reply: `Bank invoice batch created: ${batch.reference} · ${batch.employees} emp · ₹${batch.total}`,
    data: result,
    document: {
      type: 'bank_invoice',
      format: payload.format === 'excel' ? 'excel' : 'pdf',
      month: payload.month,
      organizationId: null,
      locationId: null,
      locationIds: payload.locationIds,
      employeeIds: null,
      batchId: batch.id,
      reprint: true,
      title: `Bank invoice batch — ${batch.reference} — ${payload.month}`,
    },
    source: 'tool',
    execution: { status: 'completed', verified: true },
  };
}

function buildPayrollRunPending({ month, locationIds, format }) {
  return {
    toolName: 'create_payroll_run_batch',
    payload: {
      month,
      locationIds,
      format: format || 'pdf',
    },
  };
}

async function summarizePayrollRunAction(payload, language = 'hi-IN') {
  const names = [];
  for (const id of (payload.locationIds || []).slice(0, 5)) {
    names.push(await ensureLocationLabel(id));
  }
  const extra = (payload.locationIds || []).length > 5
    ? ` +${payload.locationIds.length - 5}`
    : '';
  return language.startsWith('hi')
    ? `${payload.month} का payroll run batch बनेगा (${names.join(', ')}${extra}) — locations printed mark होंगी। Confirm करें।`
    : `Create payroll run for ${payload.month} (${names.join(', ')}${extra}) and mark locations printed. Confirm.`;
}

async function executePayrollRunAction(user, payload) {
  const result = await createDocumentBatch(user, payload, 'payroll');
  const batch = result.batch;
  return {
    ok: true,
    reply: `Payroll run created: ${batch.reference} · ${batch.employees} emp · ₹${batch.total}`,
    data: result,
    document: {
      type: 'payroll_run',
      format: payload.format === 'excel' ? 'excel' : 'pdf',
      month: payload.month,
      organizationId: null,
      locationId: null,
      locationIds: payload.locationIds,
      employeeIds: null,
      batchId: batch.id,
      reprint: true,
      title: `Payroll run — ${batch.reference} — ${payload.month}`,
    },
    source: 'tool',
    execution: { status: 'completed', verified: true },
  };
}

async function prepareWriteOpsPending(user, intent, slots = {}, language = 'hi-IN', timeZone = 'Asia/Kolkata', rawText = '') {
  const month = slots.month || currentMonthInTimeZone(timeZone);
  const format = slots.format === 'excel' ? 'excel' : 'pdf';

  if (intent === 'set_overtime') {
    const hours = extractHours(rawText, slots);
    if (hours === null) {
      return {
        success: true,
        reply: language.startsWith('hi')
          ? 'Overtime hours बताएँ — जैसे "12 hours" या clear करने के लिए "0 hours"।'
          : 'How many overtime hours? e.g. "12 hours" or "0 hours" to clear.',
        source: 'validation',
        intent,
      };
    }
    let { organizationId, locationId } = await resolveLocationIds(slots);
    let employeeId = slots.employeeId || null;
    if (employeeId) {
      const emp = await getEmployeeById(employeeId);
      organizationId = organizationId || emp?.organizationId || null;
      locationId = locationId || emp?.locationId || null;
    }
    if (!employeeId || !organizationId || !locationId) {
      return {
        success: true,
        reply: language.startsWith('hi')
          ? 'Overtime के लिए employee और location दोनों चाहिए।'
          : 'Overtime needs both employee and location.',
        source: 'validation',
        intent,
      };
    }
    const pending = buildOvertimePending({ organizationId, locationId, employeeId, month, hours });
    const summary = await summarizeOvertimeAction(pending.payload, language);
    return { ready: true, toolName: pending.toolName, summary, payload: pending.payload };
  }

  if (intent === 'create_bank_invoice_batch' || intent === 'create_payroll_run_batch') {
    const { organizationId, locationId, locationIds } = await resolveLocationIds(slots);
    let ids = locationIds;
    if (!ids.length && organizationId && slots.locationScope === 'all_in_org') {
      ids = (await getLocationsByOrganizationId(organizationId, { status: 'active' })).map((item) => item.id);
    }
    if (!ids.length && locationId) ids = [locationId];
    if (!ids.length) {
      // Default: all pending locations for the month
      const kind = intent === 'create_payroll_run_batch' ? 'payroll' : 'bank';
      const data = await listDocumentLocations(user, { month }, kind);
      ids = data.organizations.flatMap((org) => (
        org.locations.filter((loc) => loc.status === 'pending' && loc.employees > 0).map((loc) => loc.locationId)
      ));
    }
    if (!ids.length) {
      return {
        success: true,
        reply: language.startsWith('hi')
          ? `${month} में कोई pending location नहीं मिली। Location बताएँ या पहले attendance/payroll बनाएँ।`
          : `No pending locations for ${month}. Name a location, or prepare attendance/payroll first.`,
        source: 'validation',
        intent,
      };
    }
    if (intent === 'create_bank_invoice_batch') {
      const pending = buildBankBatchPending({
        month,
        locationIds: ids,
        letterDate: currentDateInTimeZone(timeZone),
        format,
        skipMissing: true,
      });
      const summary = await summarizeBankBatchAction(pending.payload, language);
      return { ready: true, toolName: pending.toolName, summary, payload: pending.payload };
    }
    const pending = buildPayrollRunPending({ month, locationIds: ids, format });
    const summary = await summarizePayrollRunAction(pending.payload, language);
    return { ready: true, toolName: pending.toolName, summary, payload: pending.payload };
  }

  return {
    success: false,
    reply: language.startsWith('hi') ? 'यह write action support नहीं है।' : 'Unsupported write action.',
    source: 'validation',
    intent,
  };
}

async function executeOpsAction(user, toolName, payload, timeZone = 'Asia/Kolkata') {
  if (toolName === 'set_overtime') return executeOvertimeAction(user, payload, timeZone);
  if (toolName === 'create_bank_invoice_batch') return executeBankBatchAction(user, payload);
  if (toolName === 'create_payroll_run_batch') return executePayrollRunAction(user, payload);
  return {
    ok: false,
    reply: `Unsupported pending action: ${toolName}`,
    source: 'validation',
  };
}

module.exports = {
  WRITE_OPS,
  STATUTORY_DOC_TYPES,
  isWriteOpsIntent,
  extractHours,
  detectStatutoryDocType,
  countPendingBankLocations,
  summarizeBankPayments,
  dashboardSummaryReply,
  listStatutoryReply,
  buildStatutoryDownloadPlan,
  listBatchesReply,
  prepareWriteOpsPending,
  executeOpsAction,
};
