const mongoose = require('mongoose');
const ClientInvoice = require('../models/ClientInvoice');
const InvoiceSetup = require('../models/InvoiceSetup');
const Location = require('../models/Location');
const User = require('../models/User');
const { httpError } = require('../utils/httpError');
const { getDocumentSettings, getInvoiceSettingsFor } = require('./documentSettingsService');
const { calculatePayrollWithDeductions, monthRange } = require('./payrollService');

const MONTH_NAMES = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const QTY_SOURCES = new Set(['manual', 'mandays', 'manmonths', 'persons']);
const LABOUR_QTY_SOURCES = new Set(['mandays', 'manmonths', 'persons']);
const LABOUR_LINE = {
  mandays: { unit: 'MND', description: '{count} no. {category} Manpower @{wage} Per day' },
  manmonths: { unit: 'Month', description: '{count} no. {category} Manpower @{wage} X {days} days' },
  persons: { unit: 'No', description: '{count} no. {category} Manpower @{wage} X {days} days' },
};
const RATE_SOURCES = new Set(['auto', 'relieving', 'fixed']);
const SECTIONS = new Set(['service', 'supply']);
const FREQUENCIES = new Set(['monthly', 'yearly', 'once']);
const LABOUR_LAYOUTS = new Set(['itemised', 'statutory', 'inclusive']);
const MAX_ITEMS = 30;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Resolve the per-location labour table format (falls back from older rateBreakup boolean). */
function labourLayoutOf(setup) {
  if (LABOUR_LAYOUTS.has(setup?.labourLayout)) return setup.labourLayout;
  return setup?.rateBreakup === false ? 'inclusive' : 'itemised';
}

function currentMonth() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
}

/** Current on/off flags on the setup document (not month-resolved). */
function currentChargeFlags(setup) {
  return {
    serviceCharge: setup?.serviceCharge !== false,
    overheadCharge: setup?.overheadCharge !== false,
  };
}

/**
 * Service / overhead on-off for `month`, using chargeHistory for older periods.
 * If the setup switch is currently OFF, that always wins — never bill a charge the
 * location has turned off (avoids 0.001% rows when Invoice setup → Service charge is Off).
 */
function resolveChargeFlags(setup, month) {
  const current = currentChargeFlags(setup);
  const effectiveFrom = setup?.chargesEffectiveFrom || '';
  const history = setup?.chargeHistory || [];
  if (!MONTH_PATTERN.test(month || '')) return current;
  if (!effectiveFrom || month >= effectiveFrom || !history.length) return current;
  const covering = [...history].reverse().find((period) => (period.fromMonth || '') <= month && month < period.toMonth);
  const oldest = [...history].sort((left, right) => (left.fromMonth || '').localeCompare(right.fromMonth || ''))[0];
  const period = covering || oldest;
  if (!period) return current;
  return {
    serviceCharge: current.serviceCharge ? period.serviceCharge !== false : false,
    overheadCharge: current.overheadCharge ? period.overheadCharge !== false : false,
  };
}

/** Archives previous on/off flags when they change, dated from chargesEffectiveFrom. */
function chargeHistoryFor(previous, values) {
  const before = currentChargeFlags(previous || {});
  const next = {
    serviceCharge: values.serviceCharge !== false,
    overheadCharge: values.overheadCharge !== false,
  };
  const changed = before.serviceCharge !== next.serviceCharge || before.overheadCharge !== next.overheadCharge;
  const priorHistory = previous?.chargeHistory || [];
  if (!changed) {
    if (!values.chargesEffectiveFrom && priorHistory.length) values.chargesEffectiveFrom = previous.chargesEffectiveFrom || '';
    return priorHistory;
  }
  const previousFrom = previous?.chargesEffectiveFrom || '';
  const chosen = values.chargesEffectiveFrom && values.chargesEffectiveFrom !== previousFrom
    ? values.chargesEffectiveFrom
    : '';
  values.chargesEffectiveFrom = chosen || currentMonth();
  if (!MONTH_PATTERN.test(values.chargesEffectiveFrom)) {
    throw httpError(400, 'Charges effective from must be a valid month.');
  }
  // Replacing from a month on or before the previous start never applied, so skip archiving.
  if (previousFrom && values.chargesEffectiveFrom <= previousFrom) return priorHistory;
  return [
    ...priorHistory,
    {
      serviceCharge: before.serviceCharge,
      overheadCharge: before.overheadCharge,
      fromMonth: previousFrom,
      toMonth: values.chargesEffectiveFrom,
      changedAt: new Date(),
    },
  ];
}

function requireAdmin(user) {
  if (user.role !== 'admin') throw httpError(403, 'Only admins can manage invoices.');
}

/** Rates keep 3 dp (e.g. 3153.540); money/amounts keep 2 dp (paise) so totals match the printed bill. */
function round(value, decimals = 3) {
  const factor = 10 ** decimals;
  return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

function roundRate(value) {
  return round(value, 3);
}

function roundMoney(value) {
  return round(value, 2);
}

function text(value, label, max) {
  const result = typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '';
  if (result.length > max) throw httpError(400, `${label} must be ${max} characters or fewer.`);
  return result;
}

function number(value, label, { min = 0, max = 100000000, fallback = 0 } = {}) {
  if (value === undefined || value === null || value === '') return fallback;
  const result = Number(value);
  if (!Number.isFinite(result) || result < min || result > max) throw httpError(400, `${label} must be a number between ${min} and ${max}.`);
  return result;
}

function isoDate(value, label, { required = false } = {}) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (!result) {
    if (required) throw httpError(400, `${label} is required.`);
    return '';
  }
  const date = new Date(`${result}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== result) {
    throw httpError(400, `Enter a valid ${label.toLowerCase()}.`);
  }
  return result;
}

function qtyDecimalsFor(item) {
  if (item.qtySource === 'persons' || /^no\.?$/i.test(item.unit || '')) return 0;
  // Man-days / man-months qty print with 2 decimals.
  return 2;
}

async function findLocation(organizationId, locationId) {
  if (!mongoose.isValidObjectId(organizationId) || !mongoose.isValidObjectId(locationId)) throw httpError(400, 'Invalid location.');
  const location = await Location.findOne({ _id: locationId, organizationId }).lean();
  if (!location) throw httpError(404, 'Location not found for this organization.');
  return location;
}

async function organizationAddress(organizationId) {
  const organization = await User.findOne({ _id: organizationId, role: 'organization' }).select('address').lean();
  return organization?.address || '';
}

function workTitleDefault(location, orgAddress) {
  return [location.workName, orgAddress].filter(Boolean).join(' at ');
}

function defaultItems(categories, qtySource = 'mandays') {
  const service = (categories.length ? categories : ['']).map((category) => ({
    ...LABOUR_LINE[qtySource],
    rateSource: 'auto',
    explain: true,
    rate: 0,
    qtySource,
    skillCategory: category,
    defaultQty: 0,
    section: 'service',
  }));
  return [
    ...service,
    { description: 'Uniforms Charge Rembersment', unit: 'No', rateSource: 'fixed', explain: false, rate: 0, qtySource: 'manual', skillCategory: '', defaultQty: 0, section: 'supply' },
  ];
}

/** Auto = from wages; relieving = % of auto rate; fixed = typed amount (supply, or OT/unplan extras). */
function rateSourceOf(item) {
  return RATE_SOURCES.has(item.rateSource) ? item.rateSource : 'auto';
}

function sameSkill(left, right) {
  return (left || '').trim().toLowerCase() === (right || '').trim().toLowerCase();
}

function percent(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

/** Contract loadings from Settings → Invoice, applied on top of the employees' wages. */
function rateRules(settings, options = {}) {
  const epf = percent(settings.epfRate);
  const esic = percent(settings.esicRate);
  const bonus = percent(settings.bonusRate);
  // Per-location InvoiceSetup flags turn these off without changing org Settings rates.
  // Flag off OR rate 0 → omit the line (do not show Service Charge @ 0.001%).
  const serviceEnabled = options.serviceCharge !== false;
  const overheadEnabled = options.overheadCharge !== false;
  const service = serviceEnabled ? percent(settings.serviceChargeRate) : 0;
  // contractorProfitRate is the current field; older settings used overheadRate.
  const contractorProfit = overheadEnabled
    ? percent(settings.contractorProfitRate ?? settings.overheadRate)
    : 0;
  return {
    epf,
    esic,
    bonus,
    contractorProfit,
    service,
    epfCeiling: percent(settings.epfWageCeiling),
    esicCeiling: percent(settings.esicWageCeiling),
    bonusCeiling: percent(settings.bonusWageCeiling),
    relieving: percent(settings.relievingRate) / 100,
    monthDays: Math.max(1, Math.round(percent(settings.monthDays)) || 26),
  };
}

function dailyWageOf(line) {
  return line.dailySalary > 0 ? line.dailySalary : (line.basicPay || 0) + (line.dearnessAllowance || 0);
}

/** EPF is charged on wages up to the monthly ceiling; a day line uses ceiling ÷ paid days in a month. */
function epfCapPerUnit(item, rules) {
  if (!rules.epfCeiling) return Infinity;
  return isMonthly(item) ? rules.epfCeiling : rules.epfCeiling / rules.monthDays;
}

/** ESIC is charged on wages up to the monthly ceiling; a day line uses ceiling ÷ paid days in a month. */
function esicCapPerUnit(item, rules) {
  if (!rules.esicCeiling) return Infinity;
  return isMonthly(item) ? rules.esicCeiling : rules.esicCeiling / rules.monthDays;
}

/** Bonus is charged on wages up to the monthly ceiling; a day line uses ceiling ÷ paid days in a month. */
function bonusCapPerUnit(item, rules) {
  if (!rules.bonusCeiling) return Infinity;
  return isMonthly(item) ? rules.bonusCeiling : rules.bonusCeiling / rules.monthDays;
}

/** One unit (day or month): wages + EPF + ESIC + bonus, then contractor profit on those, then service charge. */
function unitParts(item, wage, rules) {
  const wages = wage * (isMonthly(item) ? rules.monthDays : 1);
  const epf = (Math.min(wages, epfCapPerUnit(item, rules)) * rules.epf) / 100;
  const esic = (Math.min(wages, esicCapPerUnit(item, rules)) * rules.esic) / 100;
  const bonus = (Math.min(wages, bonusCapPerUnit(item, rules)) * rules.bonus) / 100;
  const statutory = wages + epf + esic + bonus;
  const contractorProfit = (statutory * rules.contractorProfit) / 100;
  const service = ((statutory + contractorProfit) * rules.service) / 100;
  return { wages, epf, esic, bonus, contractorProfit, service, total: statutory + contractorProfit + service };
}

/** Employees, man-days and the man-day weighted daily wage for one skill category (blank = everyone). */
function groupStats(lines, skillCategory) {
  const wanted = (skillCategory || '').trim().toLowerCase();
  const group = lines.filter((line) => !wanted || (line.skillCategory || '').trim().toLowerCase() === wanted);
  const working = group.filter((line) => line.paidDays > 0);
  const manDays = working.reduce((sum, line) => sum + line.paidDays, 0);
  const priced = (working.length ? working : group).filter((line) => dailyWageOf(line) > 0);
  const weight = (line) => (working.length ? line.paidDays : 1);
  const totalWeight = priced.reduce((sum, line) => sum + weight(line), 0);
  const wage = totalWeight ? roundRate(priced.reduce((sum, line) => sum + dailyWageOf(line) * weight(line), 0) / totalWeight) : 0;
  const designations = new Map();
  for (const line of working.length ? working : group) {
    if (line.designation) designations.set(line.designation, (designations.get(line.designation) || 0) + 1);
  }
  const designation = [...designations.entries()].sort((left, right) => right[1] - left[1]).map(([name]) => name).join(' & ');
  return { count: working.length || group.length, manDays, wage, designation, working };
}

function isMonthly(item) {
  return item.qtySource === 'manmonths' || item.qtySource === 'persons' || /month/i.test(item.unit || '');
}

function autoRate(item, stats, rules) {
  const parts = unitParts(item, stats.wage, rules);
  return { wages: roundMoney(parts.wages), rate: roundRate(parts.total), parts };
}

function rateDetail(source, item, stats, rules, auto) {
  if (source === 'fixed') return 'Fixed rate from setup';
  if (!stats.wage) return 'No daily wage on these employees — set it on the employee or skill category';
  const base = isMonthly(item) ? `${stats.wage.toFixed(3)} × ${rules.monthDays} days = ${auto.wages.toFixed(3)}` : stats.wage.toFixed(3);
  const parts = [
    `EPF ${rules.epf}%${rules.epfCeiling ? ` (ceiling ${rules.epfCeiling})` : ''}`,
    `ESIC ${rules.esic}%${rules.esicCeiling ? ` (ceiling ${rules.esicCeiling})` : ''}`,
    `Bonus ${rules.bonus}%${rules.bonusCeiling ? ` (ceiling ${rules.bonusCeiling})` : ''}`,
    rules.contractorProfit ? `Contractor profit ${rules.contractorProfit}%` : '',
    rules.service ? `Service ${rules.service}%` : '',
  ].filter(Boolean).join(' + ');
  const detail = `${base} + ${parts}`;
  return source === 'relieving' ? `${round(rules.relieving * 100, 4)}% of (${detail})` : detail;
}

function statutoryText(rules) {
  const bits = [
    `EPF@${rules.epf}%`,
    `ESIC@${rules.esic}%`,
    `Bonus@${rules.bonus}%`,
    rules.contractorProfit ? `Contractor profit@${rules.contractorProfit}%` : '',
    rules.service ? `Service charge@${rules.service}%` : '',
  ];
  return bits.filter(Boolean).join(', ');
}

/**
 * Amount is the source of truth (2 dp / paise). Rate is amount ÷ qty at 3 dp.
 * Do not rebuild amount from qty × rate — that drifts (e.g. 3597.78 → 3597.776).
 */
function lineShare(qty, amount, perUnit) {
  const money = roundMoney(amount);
  const rate = qty ? roundRate(money / qty) : roundRate(perUnit);
  return { qty, rate, amount: money };
}

/**
 * True rupee amounts derived from actual paid days and per-employee statutory caps.
 * Independent of quantity display mode (mandays / manmonths / persons) so switching
 * quantity type or table layout never distorts the invoice total.
 */
function trueAmountsFor(stats, rules) {
  const dayParts = unitParts({ qtySource: 'mandays', unit: 'MND' }, stats.wage, rules);
  const wages = stats.working.length
    ? roundMoney(stats.working.reduce((sum, line) => sum + dailyWageOf(line) * line.paidDays, 0))
    : roundMoney(stats.manDays * stats.wage);
  const epfRaw = rules.epfCeiling && stats.working.length
    ? stats.working.reduce((sum, line) => sum + Math.min(dailyWageOf(line) * line.paidDays, rules.epfCeiling), 0) * rules.epf / 100
    : stats.manDays * dayParts.epf;
  const esicRaw = rules.esicCeiling && stats.working.length
    ? stats.working.reduce((sum, line) => sum + Math.min(dailyWageOf(line) * line.paidDays, rules.esicCeiling), 0) * rules.esic / 100
    : stats.manDays * dayParts.esic;
  const bonusRaw = rules.bonusCeiling && stats.working.length
    ? stats.working.reduce((sum, line) => sum + Math.min(dailyWageOf(line) * line.paidDays, rules.bonusCeiling), 0) * rules.bonus / 100
    : stats.manDays * dayParts.bonus;
  const epf = roundMoney(epfRaw);
  const esic = roundMoney(esicRaw);
  const bonus = roundMoney(bonusRaw);
  const statutory = roundMoney(wages + epf + esic + bonus);
  const contractorProfit = roundMoney(statutory * rules.contractorProfit / 100);
  const service = roundMoney((statutory + contractorProfit) * rules.service / 100);
  const perDayCapped = Boolean(
    stats.working.length && (
      (rules.epfCeiling && stats.working.some((line) => dailyWageOf(line) * line.paidDays > rules.epfCeiling))
      || (rules.esicCeiling && stats.working.some((line) => dailyWageOf(line) * line.paidDays > rules.esicCeiling))
      || (rules.bonusCeiling && stats.working.some((line) => dailyWageOf(line) * line.paidDays > rules.bonusCeiling))
    ),
  );
  // Match the printed per-day rate breakup (2 dp per day × man-days) when no employee exceeds a wage ceiling.
  const total = perDayCapped
    ? roundMoney(statutory + contractorProfit + service)
    : roundMoney(stats.manDays * roundMoney(dayParts.total));
  return { wages, epf, esic, bonus, statutory, contractorProfit, service, total, dayParts };
}

/**
 * EPF line using true per-employee capped EPF amount regardless of qtySource.
 * When everyone on mandays is over the ceiling, the line reads over full months.
 */
function epfLine(item, stats, rules, qty, parts, exactEpf) {
  const perUnit = roundRate(parts.epf);
  if (item.qtySource === 'mandays' && rules.epfCeiling && stats.working.length) {
    const monthWages = stats.working.map((line) => dailyWageOf(line) * line.paidDays);
    if (monthWages.every((wages) => wages >= rules.epfCeiling)) {
      const fullQty = stats.working.length * rules.monthDays;
      return { qty: fullQty, qtyDecimals: 0, ...lineShare(fullQty, exactEpf, 0), capped: true };
    }
  }
  return { qty, qtyDecimals: qtyDecimalsFor(item), ...lineShare(qty, exactEpf, perUnit), capped: false };
}

/**
 * A labour line itemised as separate wage, EPF, ESIC, bonus, contractor profit and service charge rows.
 * `extras` (OT / unplan / fixed service lines for this skill) sit before contractor profit and join its base.
 */
function breakupItems(item, description, stats, rules, qty, extras = []) {
  const parts = unitParts(item, stats.wage, rules);
  const exact = trueAmountsFor(stats, rules);
  const who = `${item.skillCategory ? `${item.skillCategory} ` : ''}Manpower`;
  const decimals = qtyDecimalsFor(item);
  const row = (component, text, values, detail) => ({
    description: text,
    unit: item.unit || '',
    qtyDecimals: decimals,
    ...values,
    section: 'service',
    component,
    qtySource: item.qtySource || 'manual',
    skillCategory: item.skillCategory || '',
    rateSource: 'auto',
    rateDetail: detail,
  });

  const wageLine = lineShare(qty, exact.wages, parts.wages);
  const wages = wageLine.amount;
  const epf = epfLine(item, stats, rules, qty, parts, exact.epf);
  const esic = lineShare(qty, exact.esic, parts.esic);
  const bonus = lineShare(qty, exact.bonus, parts.bonus);
  const extrasTotal = roundMoney(extras.reduce((sum, line) => sum + (Number(line.amount) || 0), 0));
  const profitBase = roundMoney(wages + epf.amount + esic.amount + bonus.amount + extrasTotal);
  let contractorProfit = lineShare(qty, profitBase * rules.contractorProfit / 100, parts.contractorProfit);
  let service = lineShare(qty, (profitBase + contractorProfit.amount) * rules.service / 100, parts.service);
  // Align itemised sum with the rounded per-day total (e.g. 259 × 745.65 = 193123.35) when there are no extras.
  if (extrasTotal === 0) {
    const lineSum = roundMoney(
      wages + epf.amount + esic.amount + bonus.amount
      + (rules.contractorProfit > 0 ? contractorProfit.amount : 0)
      + (rules.service > 0 ? service.amount : 0),
    );
    const delta = roundMoney(exact.total - lineSum);
    if (delta !== 0 && Math.abs(delta) <= Math.max(1, qty * 0.01)) {
      if (rules.service > 0) service = lineShare(qty, service.amount + delta, parts.service);
      else if (rules.contractorProfit > 0) contractorProfit = lineShare(qty, contractorProfit.amount + delta, parts.contractorProfit);
    }
  }
  const cap = rules.epfCeiling ? roundMoney(rules.epfCeiling * rules.epf / 100) : 0;
  // Magarwada-style: name the monthly ceiling on the EPF line when one is configured.
  const epfText = epf.capped
    ? `EPF / EDLI @ ${rules.epf}% for ${who} @${cap}/- Per Month ( Ceiling upto ${rules.epfCeiling}/- )`
    : rules.epfCeiling
      ? `EPF / EDLI @ ${rules.epf}% On ${rules.epfCeiling}/- Per Manpower`
      : `EPF / EDLI @ ${rules.epf}% for ${who}`;
  const esicText = rules.esicCeiling
    ? `ESIC @ ${rules.esic}% for ${who} ( Ceiling upto ${rules.esicCeiling}/- )`
    : `ESIC @ ${rules.esic}% for ${who}`;
  const profitParts = extrasTotal
    ? 'wages + EPF + ESIC + bonus + OT / unplan'
    : 'wages + EPF + ESIC + bonus';

  return [
    row('wage', description, wageLine, isMonthly(item) ? `Actual paid days × daily wage (monthly ref: ${stats.wage.toFixed(3)} × ${rules.monthDays})` : 'Daily wage'),
    rules.epf ? row('epf', epfText, { qty: epf.qty, qtyDecimals: epf.qtyDecimals, rate: epf.rate, amount: epf.amount }, `${rules.epf}% of wages${rules.epfCeiling ? `, capped at ${rules.epfCeiling} per month` : ''}`) : null,
    rules.esic ? row('esic', esicText, esic, `${rules.esic}% of wages${rules.esicCeiling ? `, capped at ${rules.esicCeiling} per month` : ''}`) : null,
    rules.bonus ? row('bonus', `BONUS @ ${rules.bonus}% for ${who}`, bonus, `${rules.bonus}% of wages${rules.bonusCeiling ? `, capped at ${rules.bonusCeiling} per month` : ''}`) : null,
    ...extras,
    rules.contractorProfit > 0 ? row('contractorProfit', `Contractor Profit @ ${rules.contractorProfit}% ( Excluding GST )`, contractorProfit, `${rules.contractorProfit}% of ${profitParts}`) : null,
    rules.service > 0 ? row('service', `Service Charge @ ${rules.service}% ( Excluding GST )`, service, `${rules.service}% of ${profitParts} + contractor profit`) : null,
  ].filter(Boolean);
}

/** Bracketed / trailing note under the description for combined layouts. */
function explanation(source, item, stats, rules, auto, layout = 'inclusive') {
  if (source !== 'auto' || !stats.wage) return '';
  const who = stats.designation || item.skillCategory || 'Manpower';
  if (layout === 'inclusive') {
    // Rangpo-style: one all-in rate with a short statutory note.
    if (isMonthly(item)) return `(${who}@${stats.wage.toFixed(3)} Per days) Including all total Statutory Wages`;
    return `(${who}@${stats.wage.toFixed(3)} Per day) Including all total Statutory Wages`;
  }
  // Magarwada-style: name EPF / ESIC / Bonus in the description.
  if (isMonthly(item)) return `(${who} @${stats.wage.toFixed(3)}= ${Math.round(auto.wages)}/- PM, ${statutoryText(rules, layout)})`;
  return `(${who} @${stats.wage.toFixed(3)} Per day, ${statutoryText(rules, layout)})`;
}

function fillDescription(description, stats, rules, item) {
  const monthly = round(stats.wage * rules.monthDays);
  return description
    .replace(/\{count\}/gi, String(stats.count))
    .replace(/\{category\}\s*/gi, item.skillCategory ? `${item.skillCategory} ` : '')
    .replace(/\{statutory\}/gi, statutoryText(rules, 'statutory'))
    .replace(/\{mandays\}/gi, String(round(stats.manDays)))
    .replace(/\{designation\}/gi, stats.designation || '')
    .replace(/\{wage\}/gi, stats.wage.toFixed(3))
    .replace(/\{days\}/gi, String(rules.monthDays))
    .replace(/\{monthly\}/gi, String(Math.round(monthly)))
    .replace(/\{epf\}/gi, String(rules.epf))
    .replace(/\{esic\}/gi, String(rules.esic))
    .replace(/\{bonus\}/gi, String(rules.bonus))
    .replace(/\{unit\}/gi, item.unit || '');
}

function publicSetup(setup, location, settings, orgAddress = '') {
  return {
    saved: Boolean(setup._id),
    workTitle: setup.workTitle || '',
    vendorCode: setup.vendorCode || '',
    loaNumber: setup.loaNumber || '',
    loaDate: setup.loaDate || '',
    sapPo: setup.sapPo || '',
    billToNote: setup.billToNote || '',
    gstLabel: setup.gstLabel || 'IGST',
    gstRate: setup.gstRate ?? 18,
    firstRaBillNo: setup.firstRaBillNo || 1,
    firstInvoiceSeq: setup.firstInvoiceSeq || 1,
    items: (setup.items || []).map((item) => ({
      description: item.description,
      unit: item.unit || '',
      rateSource: rateSourceOf(item),
      explain: item.explain !== false,
      rate: item.rate || 0,
      qtySource: item.qtySource || 'manual',
      skillCategory: item.skillCategory || '',
      defaultQty: item.defaultQty || 0,
      section: item.section || 'service',
      frequency: item.frequency || 'monthly',
      billMonth: item.billMonth || '',
    })),
    autoLabour: setup.autoLabour !== false,
    serviceCharge: setup.serviceCharge !== false,
    overheadCharge: setup.overheadCharge !== false,
    chargesEffectiveFrom: setup.chargesEffectiveFrom || '',
    chargeHistory: (setup.chargeHistory || []).map((period) => ({
      serviceCharge: period.serviceCharge !== false,
      overheadCharge: period.overheadCharge !== false,
      fromMonth: period.fromMonth || '',
      toMonth: period.toMonth || '',
      changedAt: period.changedAt || null,
    })),
    labourLayout: labourLayoutOf(setup),
    rateBreakup: labourLayoutOf(setup) === 'itemised',
    labourQtyType: LABOUR_QTY_SOURCES.has(setup.labourQtyType) ? setup.labourQtyType : '',
    defaultLabourQty: labourQtyDefault(settings),
    defaultVendorCode: settings.vendorCode,
    defaultWorkTitle: workTitleDefault(location, orgAddress),
    defaultLoaNumber: location.loaReference || '',
    defaultSapPo: location.opNumber || '',
    locationEmployeeId: location.employeeId || '',
  };
}

async function loadSetup(location) {
  const saved = await InvoiceSetup.findOne({ locationId: location._id }).lean();
  if (saved) return saved;
  return {
    workTitle: '',
    vendorCode: '',
    loaNumber: '',
    loaDate: '',
    sapPo: '',
    billToNote: '',
    gstLabel: 'IGST',
    gstRate: 18,
    firstRaBillNo: 1,
    firstInvoiceSeq: 1,
    autoLabour: true,
    serviceCharge: true,
    overheadCharge: true,
    chargesEffectiveFrom: '',
    chargeHistory: [],
    labourLayout: 'itemised',
    rateBreakup: true,
    labourQtyType: '',
    items: defaultItems([]).filter((item) => item.section === 'supply'),
  };
}

async function locationLines(location, month) {
  const { fromDate, toDate } = monthRange(month);
  // With deductions so overtimeWages is filled (same as the wage register) for OT invoice lines.
  const payroll = await calculatePayrollWithDeductions({ role: 'admin' }, {
    organizationId: String(location.organizationId),
    locationId: String(location._id),
    fromDate,
    toDate,
  });
  return payroll.lines;
}

/** Payroll OT for one skill — Magarwada-style unplan / overtime line before contractor profit. */
function overtimeExtrasForSkill(lines, skillCategory) {
  const wanted = (skillCategory || '').trim().toLowerCase();
  const group = lines.filter((line) => {
    if (!(Number(line.overtimeWages) > 0)) return false;
    if (!wanted) return true;
    return (line.skillCategory || '').trim().toLowerCase() === wanted;
  });
  const amount = roundMoney(group.reduce((sum, line) => sum + (Number(line.overtimeWages) || 0), 0));
  if (!(amount > 0)) return [];
  const designation = group.find((line) => line.designation)?.designation || skillCategory || 'Manpower';
  return [{
    description: `Unplan Expences / Over time Charge for ${designation}`,
    unit: 'Month',
    qty: 1,
    qtyDecimals: 0,
    rate: amount,
    amount,
    section: 'service',
    component: '',
    qtySource: 'manual',
    skillCategory: skillCategory || '',
    rateSource: 'fixed',
    rateDetail: 'Overtime wages from payroll / wage register',
  }];
}

function looksLikeOvertimeExtra(item) {
  return /over\s*time|unplan/i.test(item.description || '');
}

async function getInvoiceSetup(user, organizationId, locationId) {
  requireAdmin(user);
  const location = await findLocation(organizationId, locationId);
  const [setup, settings, orgAddress] = await Promise.all([
    loadSetup(location),
    getDocumentSettings('invoice'),
    organizationAddress(organizationId),
  ]);
  return { setup: publicSetup(setup, location, settings, orgAddress) };
}

function billingOf(item, label) {
  const frequency = FREQUENCIES.has(item.frequency) ? item.frequency : 'monthly';
  const billMonth = String(item.billMonth || '').trim();
  if (frequency === 'yearly' && !/^(0[1-9]|1[0-2])$/.test(billMonth)) throw httpError(400, `${label}: choose the month it is billed every year.`);
  if (frequency === 'once' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(billMonth)) throw httpError(400, `${label}: choose the month it is billed once.`);
  return { frequency, billMonth: frequency === 'monthly' ? '' : billMonth };
}

function parseSetupItems(items, autoLabour) {
  if (!Array.isArray(items)) throw httpError(400, 'Invoice lines are missing.');
  if (!autoLabour && items.length === 0) throw httpError(400, 'Add at least one invoice line.');
  if (items.length > MAX_ITEMS) throw httpError(400, `Use ${MAX_ITEMS} invoice lines or fewer.`);
  return items.map((item, index) => {
    const label = `Line ${index + 1}`;
    const description = text(item?.description, `${label} description`, 300);
    if (!description) throw httpError(400, `${label} needs a description.`);
    const qtySource = QTY_SOURCES.has(item.qtySource) ? item.qtySource : 'manual';
    const section = SECTIONS.has(item.section) ? item.section : 'service';
    const rateSource = rateSourceOf({ rateSource: item.rateSource, section });
    return {
      description,
      unit: text(item.unit, `${label} unit`, 20),
      rateSource,
      explain: item.explain !== false,
      rate: rateSource === 'fixed' ? roundRate(number(item.rate, `${label} rate`)) : 0,
      qtySource,
      // Keep skill on manual extras too — OT/unplan folds into that skill’s contractor profit.
      skillCategory: text(item.skillCategory, `${label} skill category`, 60),
      defaultQty: round(number(item.defaultQty, `${label} quantity`), 2),
      section: SECTIONS.has(item.section) ? item.section : 'service',
      ...billingOf(item, label),
    };
  });
}

async function saveInvoiceSetup(user, organizationId, locationId, input = {}) {
  requireAdmin(user);
  const location = await findLocation(organizationId, locationId);
  const previous = await InvoiceSetup.findOne({ locationId: location._id }).lean();
  const values = {
    organizationId: location.organizationId,
    locationId: location._id,
    workTitle: text(input.workTitle, 'Name of work', 300),
    vendorCode: text(input.vendorCode, 'Vendor code', 40),
    loaNumber: text(input.loaNumber, 'LOA number', 120),
    loaDate: isoDate(input.loaDate, 'LOA date'),
    sapPo: text(input.sapPo, 'SAP PO', 60),
    billToNote: text(input.billToNote, 'Footer note', 200),
    gstLabel: text(input.gstLabel, 'Tax label', 20) || 'IGST',
    gstRate: round(number(input.gstRate, 'Tax rate', { max: 100, fallback: 18 })),
    firstRaBillNo: Math.round(number(input.firstRaBillNo, 'First RA bill number', { min: 1, max: 100000, fallback: 1 })),
    firstInvoiceSeq: Math.round(number(input.firstInvoiceSeq, 'First invoice number', { min: 1, max: 10000000, fallback: 1 })),
    autoLabour: input.autoLabour !== false,
    serviceCharge: input.serviceCharge !== false,
    overheadCharge: input.overheadCharge !== false,
    chargesEffectiveFrom: typeof input.chargesEffectiveFrom === 'string' ? input.chargesEffectiveFrom.trim() : '',
    labourLayout: labourLayoutOf({
      labourLayout: input.labourLayout,
      rateBreakup: input.rateBreakup,
    }),
    rateBreakup: labourLayoutOf({ labourLayout: input.labourLayout, rateBreakup: input.rateBreakup }) === 'itemised',
    labourQtyType: LABOUR_QTY_SOURCES.has(input.labourQtyType) ? input.labourQtyType : '',
    items: parseSetupItems(input.items, input.autoLabour !== false),
  };
  if (values.chargesEffectiveFrom && !MONTH_PATTERN.test(values.chargesEffectiveFrom)) {
    throw httpError(400, 'Charges effective from must be a valid month.');
  }
  values.chargeHistory = chargeHistoryFor(previous || {}, values);
  const [setup, settings, orgAddress] = await Promise.all([
    InvoiceSetup.findOneAndUpdate({ locationId: location._id }, { $set: values }, { returnDocument: 'after', upsert: true, runValidators: true }).lean(),
    getDocumentSettings('invoice'),
    organizationAddress(organizationId),
  ]);
  return { setup: publicSetup(setup, location, settings, orgAddress) };
}

function periodOf(month) {
  const { year, monthNumber, fromDate, toDate } = monthRange(month);
  const dmy = (value) => value.split('-').reverse().join('-');
  return {
    month,
    label: `${MONTH_NAMES[monthNumber - 1]}-${year}`,
    fromDate: dmy(fromDate),
    toDate: dmy(toDate),
    daysInMonth: Number(toDate.slice(-2)),
  };
}

/**
 * Indian financial year key from an ISO date — April–March.
 * e.g. 2026-03-15 → "25-26", 2026-04-01 → "26-27". Used in numbers like AMC/26-27/01.
 */
function invoiceYearOf(isoValue) {
  const raw = String(isoValue || '').slice(0, 10);
  const year = Number(raw.slice(0, 4)) || new Date().getFullYear();
  const month = Number(raw.slice(5, 7)) || (new Date().getMonth() + 1);
  const startYear = month >= 4 ? year : year - 1;
  return `${String(startYear).slice(-2)}-${String(startYear + 1).slice(-2)}`;
}

function formatInvoiceNumber(prefix, financialYear, seq) {
  const padded = seq >= 100 ? String(seq) : String(seq).padStart(2, '0');
  return `${prefix}/${financialYear}/${padded}`;
}

/**
 * Next invoice seq for the financial year — one global series (unique numbers).
 * Seed comes from the location Invoice setup (`firstInvoiceSeq`), so admins can jump to e.g. 500.
 */
async function nextInvoiceSeq(financialYear, setup, excludeId) {
  const fy = String(financialYear);
  const startYear = fy.includes('-') ? fy.slice(0, 2) : fy;
  const fyPattern = fy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const filter = {
    $or: [
      { financialYear: fy },
      { financialYear: startYear }, // older calendar-year style "26"
      { invoiceNumber: new RegExp(`/${fyPattern}/\\d+\\s*$`) },
      { invoiceNumber: new RegExp(`/${startYear}/\\d+\\s*$`) },
    ],
  };
  if (excludeId) filter._id = { $ne: excludeId };
  const rows = await ClientInvoice.find(filter).select('invoiceSeq invoiceNumber').lean();
  let maxSeq = 0;
  for (const row of rows) {
    const fromField = Number(row.invoiceSeq) || 0;
    const trailing = String(row.invoiceNumber || '').match(/(\d+)\s*$/);
    const fromNumber = trailing ? Number(trailing[1]) : 0;
    maxSeq = Math.max(maxSeq, fromField, fromNumber);
  }
  const start = Math.max(1, Math.round(Number(setup?.firstInvoiceSeq) || 1));
  return maxSeq >= start ? maxSeq + 1 : start;
}

async function nextRaBillNo(location, setup, excludeId) {
  const filter = { locationId: location._id };
  if (excludeId) filter._id = { $ne: excludeId };
  const last = await ClientInvoice.findOne(filter).sort({ raBillNo: -1 }).select('raBillNo').lean();
  const first = setup.firstRaBillNo || 1;
  return last && last.raBillNo >= first ? last.raBillNo + 1 : first;
}

/**
 * EPF / ESIC / bonus / profit / OT extras repeat or sit beside wages — only the wage row
 * (or the whole inclusive labour line) counts toward total quantity.
 */
function isLabourQty(item, itemised) {
  if (itemised) return item.component === 'wage';
  return !item.component || item.component === 'wage';
}

function computeTotals(items, gstRate) {
  const service = items.filter((item) => item.section === 'service');
  const supply = items.filter((item) => item.section === 'supply');
  const itemised = service.some((item) => item.component);
  const serviceTotal = roundMoney(service.reduce((sum, item) => sum + item.amount, 0));
  const supplyTotal = roundMoney(supply.reduce((sum, item) => sum + item.amount, 0));
  const grandTotal = roundMoney(serviceTotal + supplyTotal);
  // Worked in paise so an exact half paisa (e.g. 18% of 454599.25 = 81827.865) rounds up instead of drifting down.
  const gstAmount = Math.round(Math.round(serviceTotal * 100) * gstRate / 100) / 100;
  return {
    serviceQty: round(service.filter((item) => isLabourQty(item, itemised)).reduce((sum, item) => sum + item.qty, 0), 2),
    serviceTotal,
    supplyTotal,
    grandTotal,
    gstAmount,
    netPayable: roundMoney(grandTotal + gstAmount),
  };
}

function sortedItems(items) {
  return [...items.filter((item) => item.section === 'service'), ...items.filter((item) => item.section === 'supply')];
}

function publicInvoice(invoice) {
  return {
    id: String(invoice._id),
    month: invoice.month,
    invoiceNumber: invoice.invoiceNumber,
    invoiceDate: invoice.invoiceDate,
    raBillNo: invoice.raBillNo,
    partyName: invoice.partyName,
    vendorCode: invoice.vendorCode,
    workTitle: invoice.workTitle,
    loaNumber: invoice.loaNumber,
    loaDate: invoice.loaDate,
    sapPo: invoice.sapPo,
    billToNote: invoice.billToNote,
    gstLabel: invoice.gstLabel,
    gstRate: invoice.gstRate,
    items: invoice.items.map((item) => ({
      description: item.description,
      unit: item.unit,
      qty: item.qty,
      qtyDecimals: item.qtyDecimals,
      rate: item.rate,
      amount: item.amount,
      section: item.section,
      component: item.component || '',
    })),
    serviceQty: invoice.serviceQty,
    serviceTotal: invoice.serviceTotal,
    supplyTotal: invoice.supplyTotal,
    grandTotal: invoice.grandTotal,
    gstAmount: invoice.gstAmount,
    netPayable: invoice.netPayable,
    activity: (invoice.activity || []).map((entry) => ({ action: entry.action, byName: entry.byName, at: entry.at })),
    createdAt: invoice.createdAt,
    updatedAt: invoice.updatedAt,
  };
}

function attendanceSummary(lines, monthDays) {
  const byCategory = new Map();
  for (const line of lines) {
    const key = line.skillCategory || 'Not set';
    const entry = byCategory.get(key) || { skillCategory: key, employees: 0, manDays: 0 };
    entry.employees += line.paidDays > 0 ? 1 : 0;
    entry.manDays += line.paidDays;
    byCategory.set(key, entry);
  }
  const categories = [...byCategory.values()].map((entry) => ({
    ...entry,
    manDays: round(entry.manDays, 2),
    manMonths: round(entry.manDays / monthDays, 2),
  }));
  const totalManDays = round(lines.reduce((sum, line) => sum + line.paidDays, 0));
  return { categories, totalManDays, employees: lines.map(employeeBreakdown) };
}

/** Daily wage is the man-day-weighted skill price across attendance days in the invoice month. */
function employeeBreakdown(line) {
  return {
    employeeId: line.employeeId,
    name: line.employeeName,
    designation: line.designation || '',
    skillCategory: line.skillCategory || '',
    presentDays: line.presentDays || 0,
    halfDays: line.halfDays || 0,
    paidLeaveDays: line.paidLeaveDays || 0,
    otherLeaveDays: line.otherLeaveDays || 0,
    absentDays: line.absentDays || 0,
    paidDays: line.paidDays || 0,
    basicPay: line.basicPay || 0,
    dearnessAllowance: line.dearnessAllowance || 0,
    dailySalary: line.dailySalary || 0,
    salary: roundMoney((line.dailySalary || 0) * (line.paidDays || 0)),
  };
}

function categoriesOf(lines) {
  const working = lines.filter((line) => line.paidDays > 0);
  return [...new Set((working.length ? working : lines).map((line) => line.skillCategory).filter(Boolean))].sort();
}

/** With auto labour on, one labour line per skill category working this month replaces the typed labour lines. */
function labourQtyDefault(settings) {
  return LABOUR_QTY_SOURCES.has(settings.labourQtyType) ? settings.labourQtyType : 'mandays';
}

/** Yearly lines bill in their month every year ("MM"); one-time lines bill only in their "YYYY-MM". */
function billedIn(item, month) {
  if (item.frequency === 'yearly') return month.slice(5, 7) === item.billMonth;
  if (item.frequency === 'once') return month === item.billMonth;
  return true;
}

function effectiveItems(setup, lines, settings, month) {
  const typed = (setup.items || []).filter((item) => billedIn(item, month));
  if (setup.autoLabour === false) return typed;
  const qtySource = LABOUR_QTY_SOURCES.has(setup.labourQtyType) ? setup.labourQtyType : labourQtyDefault(settings);
  const generated = defaultItems(categoriesOf(lines), qtySource).filter((item) => item.section === 'service');
  // Keep typed extras: supply (fixed), relieving %, or fixed OT/unplan on the service part.
  const kept = typed
    .filter((item) => !(item.section !== 'supply' && rateSourceOf(item) === 'auto'))
    .map((item) => {
      const source = rateSourceOf(item);
      return {
        ...item,
        qtySource: 'manual',
        rateSource: item.section === 'supply' ? 'fixed' : (source === 'fixed' ? 'fixed' : 'relieving'),
      };
    });
  return [...generated, ...kept];
}

function contractOf(setup, location, settings, orgAddress = '') {
  return {
    workTitle: setup.workTitle || workTitleDefault(location, orgAddress),
    vendorCode: setup.vendorCode || settings.vendorCode || '',
    loaNumber: setup.loaNumber || location.loaReference || '',
    sapPo: setup.sapPo || location.opNumber || '',
  };
}

/** Man-days: 1 qty = 1 person for 1 day. Man-months: 1 qty = {monthDays} paid days (2 dp). Persons: 1 qty = 1 person. */
function quantityOf(item, stats, rules) {
  if (item.qtySource === 'mandays') return round(stats.manDays, 2);
  if (item.qtySource === 'manmonths') return round(stats.manDays / rules.monthDays, 2);
  if (item.qtySource === 'persons') return stats.manDays > 0 ? stats.count : 0;
  return round(item.defaultQty || 0, 2);
}

function materializeLine(item, lines, rules, layout) {
  const stats = groupStats(lines, item.skillCategory || '');
  const qty = quantityOf(item, stats, rules);
  const source = rateSourceOf(item);
  const auto = autoRate(item, stats, rules, layout);
  // Relieving always uses the full inclusive auto rate as its base.
  const inclusive = autoRate(item, stats, rules, 'inclusive');
  let rate;
  let amount;
  if (source === 'auto' && item.section !== 'supply') {
    const exact = trueAmountsFor(stats, rules);
    amount = exact.total;
    rate = qty > 0 ? roundRate(amount / qty) : auto.rate;
  } else {
    rate = source === 'fixed'
      ? roundRate(item.rate || 0)
      : roundRate(inclusive.rate * rules.relieving);
    amount = roundMoney(qty * rate);
  }
  const working = item.explain === false ? '' : explanation(source, item, stats, rules, auto, layout);
  return {
    description: [fillDescription(item.description, stats, rules, item), working].filter(Boolean).join('\n'),
    unit: item.unit || '',
    qty,
    qtyDecimals: qtyDecimalsFor(item),
    rate,
    amount,
    section: item.section || 'service',
    component: '',
    qtySource: item.qtySource || 'manual',
    skillCategory: item.skillCategory || '',
    rateSource: source,
    rateDetail: rateDetail(source, item, stats, rules, source === 'relieving' ? inclusive : auto),
    labourLayout: layout,
  };
}

function computedItems(setup, lines, settings, month) {
  const charges = resolveChargeFlags(setup, month);
  const rules = rateRules(settings, {
    serviceCharge: charges.serviceCharge,
    overheadCharge: charges.overheadCharge,
  });
  const layout = labourLayoutOf(setup);
  const all = effectiveItems(setup, lines, settings, month);

  if (layout !== 'itemised') {
    return sortedItems(all.map((item) => materializeLine(item, lines, rules, layout)));
  }

  const labour = all.filter((item) => rateSourceOf(item) === 'auto' && item.section !== 'supply');
  const extras = all.filter((item) => !(rateSourceOf(item) === 'auto' && item.section !== 'supply') && item.section !== 'supply');
  const supply = all.filter((item) => item.section === 'supply');
  const used = new Set();
  const serviceRows = [];

  for (const item of labour) {
    const stats = groupStats(lines, item.skillCategory || '');
    const qty = quantityOf(item, stats, rules);
    if (!stats.wage) {
      serviceRows.push(materializeLine(item, lines, rules, layout));
      continue;
    }
    const matched = extras
      .map((extra, index) => ({ extra, index }))
      .filter(({ extra, index }) => !used.has(index) && sameSkill(extra.skillCategory, item.skillCategory));
    matched.forEach(({ index }) => used.add(index));
    const payrollOt = overtimeExtrasForSkill(lines, item.skillCategory || '');
    // Prefer payroll OT; skip typed OT/unplan extras for the same skill so ₹932 is not doubled.
    const extraRows = matched
      .map(({ extra }) => materializeLine(extra, lines, rules, layout))
      .filter((row) => !(payrollOt.length && looksLikeOvertimeExtra(row)));
    serviceRows.push(...breakupItems(
      item,
      fillDescription(item.description, stats, rules, item),
      stats,
      rules,
      qty,
      [...extraRows, ...payrollOt],
    ));
  }

  extras.forEach((extra, index) => {
    if (!used.has(index)) serviceRows.push(materializeLine(extra, lines, rules, layout));
  });

  return [...serviceRows, ...supply.map((item) => materializeLine(item, lines, rules, layout))];
}

async function previewInvoice(user, organizationId, locationId, query = {}) {
  requireAdmin(user);
  const location = await findLocation(organizationId, locationId);
  const period = periodOf(query.month);
  const [setup, settings, lines, saved, orgAddress] = await Promise.all([
    loadSetup(location),
    getInvoiceSettingsFor(query.month),
    locationLines(location, query.month),
    ClientInvoice.findOne({ locationId: location._id, month: query.month }).lean(),
    organizationAddress(organizationId),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const invoiceYear = invoiceYearOf(today);
  const [seq, raBillNo] = saved ? [saved.invoiceSeq, saved.raBillNo] : await Promise.all([
    nextInvoiceSeq(invoiceYear, setup),
    nextRaBillNo(location, setup),
  ]);
  const items = computedItems(setup, lines, settings, period.month);
  return {
    period,
    settings,
    setup: publicSetup(setup, location, settings, orgAddress),
    attendance: attendanceSummary(lines, rateRules(settings).monthDays),
    items,
    totals: computeTotals(items, setup.gstRate ?? 18),
    suggested: {
      invoiceNumber: saved ? saved.invoiceNumber : formatInvoiceNumber(settings.invoicePrefix, invoiceYear, seq),
      invoiceDate: saved ? saved.invoiceDate : today,
      raBillNo,
    },
    invoice: saved ? publicInvoice(saved) : null,
  };
}

function parseInvoiceItems(items) {
  if (!Array.isArray(items) || items.length === 0) throw httpError(400, 'The invoice needs at least one line.');
  if (items.length > MAX_ITEMS) throw httpError(400, `Use ${MAX_ITEMS} invoice lines or fewer.`);
  return sortedItems(items.map((item, index) => {
    const label = `Line ${index + 1}`;
    const description = text(item?.description, `${label} description`, 300);
    if (!description) throw httpError(400, `${label} needs a description.`);
    const qty = round(number(item.qty, `${label} quantity`), 2);
    const rate = roundRate(number(item.rate, `${label} rate`));
    return {
      description,
      unit: text(item.unit, `${label} unit`, 20),
      qty,
      qtyDecimals: Math.min(3, Math.max(0, Math.round(number(item.qtyDecimals, `${label} decimals`, { max: 3, fallback: 3 })))),
      rate,
      amount: roundMoney(qty * rate),
      section: SECTIONS.has(item.section) ? item.section : 'service',
    };
  }));
}

function activityEntry(user, action) {
  return { action, by: user.id, byName: user.name || user.email || '', at: new Date() };
}

async function saveInvoice(user, organizationId, locationId, month, input = {}) {
  requireAdmin(user);
  const location = await findLocation(organizationId, locationId);
  periodOf(month);
  const [setup, settings, existing, orgAddress] = await Promise.all([
    loadSetup(location),
    getInvoiceSettingsFor(month),
    ClientInvoice.findOne({ locationId: location._id, month }),
    organizationAddress(organizationId),
  ]);

  const invoiceDate = isoDate(input.invoiceDate, 'Invoice date', { required: true });
  const invoiceYear = invoiceYearOf(invoiceDate);
  let invoiceNumber = text(input.invoiceNumber, 'Invoice number', 60);
  let invoiceSeq;
  if (invoiceNumber) {
    const trailing = invoiceNumber.match(/(\d+)\s*$/);
    invoiceSeq = trailing ? Number(trailing[1]) : 0;
  } else {
    invoiceSeq = await nextInvoiceSeq(invoiceYear, setup, existing?._id);
    invoiceNumber = formatInvoiceNumber(settings.invoicePrefix, invoiceYear, invoiceSeq);
  }
  // Global uniqueness — one continuous series across all organizations.
  const clash = await ClientInvoice.findOne({
    invoiceNumber,
    _id: { $ne: existing?._id },
  }).select('month locationId organizationId').lean();
  if (clash) throw httpError(409, `Invoice number ${invoiceNumber} is already used by another invoice.`);

  const raBillNo = input.raBillNo === undefined || input.raBillNo === ''
    ? await nextRaBillNo(location, setup, existing?._id)
    : Math.round(number(input.raBillNo, 'RA bill number', { min: 0, max: 100000 }));
  const lines = await locationLines(location, month);
  const computed = computedItems(setup, lines, settings, month);
  const submitted = parseInvoiceItems(input.items);
  if (submitted.length !== computed.length) throw httpError(409, 'The invoice setup has changed. Press "Refill from attendance" and save again.');
  const items = submitted.map((item, index) => {
    const source = computed[index];
    const billed = existing?.items?.[index];
    if (source.component) {
      // Breakup rows are worked from attendance and wages; a saved row is kept as billed unless it changed.
      const keep = billed && billed.component === source.component && billed.qty === item.qty && billed.rate === item.rate;
      const { qty, qtyDecimals, rate, amount } = keep ? billed : source;
      return { ...item, section: source.section, component: source.component, qty, qtyDecimals, rate, amount };
    }
    const alreadyBilled = billed?.rate === item.rate;
    const rate = source.rateSource === 'fixed' || alreadyBilled ? item.rate : source.rate;
    return { ...item, section: source.section, component: '', rate, amount: roundMoney(item.qty * rate) };
  });
  const gstRate = setup.gstRate ?? 18;

  const values = {
    organizationId: location.organizationId,
    locationId: location._id,
    month,
    invoiceNumber,
    financialYear: invoiceYear,
    invoiceSeq,
    invoiceDate,
    raBillNo,
    partyName: settings.partyName,
    ...contractOf(setup, location, settings, orgAddress),
    loaDate: setup.loaDate,
    billToNote: setup.billToNote,
    gstLabel: setup.gstLabel || 'IGST',
    gstRate,
    items,
    ...computeTotals(items, gstRate),
  };

  const invoice = existing || new ClientInvoice({ createdBy: user.id });
  invoice.set(values);
  invoice.activity.push(activityEntry(user, 'save'));
  try {
    await invoice.save();
  } catch (error) {
    if (error?.code === 11000) throw httpError(409, 'An invoice for this month was just saved. Reload and try again.');
    throw error;
  }
  return { invoice: publicInvoice(invoice.toObject()) };
}

async function listInvoices(user, organizationId, locationId) {
  requireAdmin(user);
  const location = await findLocation(organizationId, locationId);
  const invoices = await ClientInvoice.find({ locationId: location._id }).sort({ month: -1 }).lean();
  return { invoices: invoices.map(publicInvoice) };
}

async function findInvoice(location, id) {
  if (!mongoose.isValidObjectId(id)) throw httpError(400, 'Invalid invoice id.');
  const invoice = await ClientInvoice.findOne({ _id: id, locationId: location._id });
  if (!invoice) throw httpError(404, 'Invoice not found.');
  return invoice;
}

async function logInvoiceActivity(user, organizationId, locationId, id, input = {}) {
  requireAdmin(user);
  if (!['pdf', 'excel', 'print'].includes(input.action)) throw httpError(400, 'Unknown invoice action.');
  const location = await findLocation(organizationId, locationId);
  const invoice = await findInvoice(location, id);
  invoice.activity.push(activityEntry(user, input.action));
  await invoice.save();
  return { invoice: publicInvoice(invoice.toObject()) };
}

async function deleteInvoice(user, organizationId, locationId, id) {
  requireAdmin(user);
  const location = await findLocation(organizationId, locationId);
  const invoice = await findInvoice(location, id);
  await invoice.deleteOne();
  return { invoice: publicInvoice(invoice.toObject()) };
}

module.exports = {
  computeTotals,
  deleteInvoice,
  getInvoiceSetup,
  listInvoices,
  logInvoiceActivity,
  previewInvoice,
  saveInvoice,
  saveInvoiceSetup,
};
