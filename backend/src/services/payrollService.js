const mongoose = require('mongoose');
const Attendance = require('../models/Attendance');
const Employee = require('../models/Employee');
const Location = require('../models/Location');
const Overtime = require('../models/Overtime');
const User = require('../models/User');
const { PAID_DAY_VALUE, isAttendanceStatus, summarizeAttendance } = require('../utils/attendanceStatus');
const { countsAttendanceOn } = require('../utils/employeeStatus');
const { applyAreaClass } = require('../utils/areaClass');
const { httpError } = require('../utils/httpError');
const { escapeRegex } = require('../utils/validation');
const { employeeMatchesLocationDesignation, employeeDesignationMongoFilter } = require('../utils/locationPosts');
const { compareBySkillCategory } = require('../utils/skillCategoryOrder');
const { getSettingsFor } = require('./documentSettingsService');
const { dailySalaryOn, loadSkillPayLookup } = require('./salaryService');

const PAYROLL_PAGE_SIZE = 10;
const MAX_PAYROLL_PAGE_SIZE = 100;
const EMPLOYEE_PAYROLL_SELECT = [
  '_id', 'organizationId', 'locationId', 'name', 'email', 'phone', 'createdAt',
  'bankName', 'bankBranch', 'bankAccountHolder', 'bankAccountNumber', 'bankRoutingCode',
  'designation', 'skillCategory', 'parentName', 'uan', 'esicNumber', 'basicPay', 'dearnessAllowance',
  'epfoApplicable', 'esicApplicable', 'bonusApplicable', 'department', 'jobTitle', 'currency', 'dailySalary',
  'status', 'disabledOn',
].join(' ');
const ATTENDANCE_PAYROLL_SELECT = 'employeeId date status';
const ORGANIZATION_PAYROLL_SELECT = '_id organizationName phone address website';

/** Prefer .select().lean() when available; keep plain .lean() for unit-test mocks. */
function leanQuery(query, fields) {
  if (fields && query && typeof query.select === 'function') return query.select(fields).lean();
  return query.lean();
}

function matchesLocationDesignation(employee, location) {
  return employeeMatchesLocationDesignation(employee.designation, location);
}

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function parseEmployeeIds(value) {
  if (value === undefined || value === null || value === '') return null;
  const ids = (Array.isArray(value) ? value : String(value).split(','))
    .map((id) => String(id).trim())
    .filter(Boolean);
  if (ids.length > 1000) throw httpError(400, 'Select 1000 employees or fewer.');
  if (ids.some((id) => !mongoose.isValidObjectId(id))) throw httpError(400, 'Invalid employee id.');
  return new Set(ids);
}

function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

async function resolveOrganizationId(user, requestedId) {
  if (user.role !== 'admin') return user.id;
  if (!requestedId) return null;
  if (!mongoose.isValidObjectId(requestedId)) throw httpError(400, 'A valid organization id is required.');
  const organization = await User.findOne({ _id: requestedId, role: 'organization' });
  if (!organization) throw httpError(404, 'Organization not found.');
  return organization.id;
}

function dayStatus(day) {
  return typeof day === 'string' ? day : day.status;
}

function dayDate(day) {
  return typeof day === 'string' ? '' : (day.date || '');
}

/** Attendance totals over a period, summed month by month so each month pays the days marked in that month. */
function monthlyAttendance(statusesByMonth = new Map()) {
  const total = { presentDays: 0, absentDays: 0, halfDays: 0, paidLeaves: 0, otherLeaves: 0, paidDays: 0 };
  for (const days of statusesByMonth.values()) {
    const counts = summarizeAttendance(days.map(dayStatus), 0);
    for (const key of Object.keys(total)) total[key] += counts[key];
  }
  total.paidDays = Math.round((total.paidDays + Number.EPSILON) * 100) / 100;
  return total;
}

/**
 * Man-day-weighted daily wage and gross pay for one employee: each paid attendance day uses the category-of-skill
 * price that applied on that calendar day.
 */
function paidWageForEmployee(employee, attendanceByMonth, skillLookup) {
  const counts = monthlyAttendance(attendanceByMonth);
  let grossPay = 0;
  for (const days of (attendanceByMonth || new Map()).values()) {
    const monthPaid = summarizeAttendance(days.map(dayStatus), 0).paidDays;
    let wageSum = 0;
    let valueSum = 0;
    for (const day of days) {
      const value = PAID_DAY_VALUE[dayStatus(day)] || 0;
      if (value <= 0) continue;
      valueSum += value;
      wageSum += dailySalaryOn(employee, dayDate(day), skillLookup) * value;
    }
    if (valueSum > 0 && monthPaid > 0) grossPay += wageSum * (monthPaid / valueSum);
  }
  grossPay = round2(grossPay);
  const dailySalary = counts.paidDays > 0
    ? round2(grossPay / counts.paidDays)
    : (Number(employee.dailySalary) || 0);
  return { counts, dailySalary, grossPay };
}

/** Overtime hours entered on the wage register for each employee, summed over the months the period touches. */
async function overtimeHoursByEmployee(employees, organizationId, fromDate, toDate) {
  const hours = new Map();
  if (employees.length === 0 || mongoose.connection.readyState !== 1) return hours;
  const records = await Overtime.find({
    employeeId: { $in: employees.map(({ _id }) => _id) },
    month: { $gte: fromDate.slice(0, 7), $lte: toDate.slice(0, 7) },
    ...(organizationId ? { organizationId } : {}),
  }).select('employeeId hours').lean();
  for (const record of records) {
    const id = String(record.employeeId);
    hours.set(id, round2((hours.get(id) || 0) + (Number(record.hours) || 0)));
  }
  return hours;
}

function buildAttendanceByEmployee(attendance, employeesById) {
  const attendanceByEmployee = new Map();
  for (const record of attendance) {
    const employeeId = String(record.employeeId);
    if (!countsAttendanceOn(employeesById.get(employeeId), record.date)) continue;
    const byMonth = attendanceByEmployee.get(employeeId) || new Map();
    const month = String(record.date || '').slice(0, 7);
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month).push({
      date: record.date,
      status: isAttendanceStatus(record.status) ? record.status : 'absent',
    });
    attendanceByEmployee.set(employeeId, byMonth);
  }
  return attendanceByEmployee;
}

function payrollLinesForEmployees(user, employees, attendanceByEmployee, overtimeHours, organizationDetailsById, wageRatesOption, skillLookup = null) {
  return employees
    .filter((employee) => employee.status !== 'disabled' || attendanceByEmployee.has(String(employee._id)))
    .map((employee) => {
      const { counts, dailySalary, grossPay } = paidWageForEmployee(
        employee,
        attendanceByEmployee.get(String(employee._id)),
        skillLookup,
      );
      const { paidDays } = counts;
      const currency = !employee.currency || employee.currency === 'NRI' ? 'INR' : employee.currency;
      const organization = organizationDetailsById.get(String(employee.organizationId)) || {};
      const basicDelta = dailySalary - (Number(employee.dailySalary) || 0);
      const basicPay = Math.round(((Number(employee.basicPay) || 0) + basicDelta) * 100) / 100;
      return {
        employeeId: String(employee._id),
        employeeName: employee.name,
        employeeEmail: employee.email,
        employeePhone: employee.phone || '',
        employeeCreatedAt: employee.createdAt || null,
        bankName: employee.bankName || '',
        bankBranch: employee.bankBranch || '',
        bankAccountHolder: employee.bankAccountHolder || '',
        bankAccountNumber: employee.bankAccountNumber
          ? user.role === 'admin' ? String(employee.bankAccountNumber) : `**** ${String(employee.bankAccountNumber).slice(-4)}`
          : '',
        bankRoutingCode: employee.bankRoutingCode || '',
        organizationName: organization.organizationName || '',
        organizationPhone: organization.phone || '',
        organizationAddress: organization.address || '',
        organizationWebsite: organization.website || '',
        designation: employee.designation || '',
        skillCategory: employee.skillCategory || '',
        parentName: employee.parentName || '',
        uan: employee.uan || '',
        esicNumber: employee.esicNumber || '',
        basicPay,
        dearnessAllowance: Number(employee.dearnessAllowance) || 0,
        epfoApplicable: Boolean(employee.epfoApplicable),
        esicApplicable: Boolean(employee.esicApplicable),
        bonusApplicable: employee.bonusApplicable !== false,
        department: employee.department || '',
        jobTitle: employee.jobTitle || '',
        currency,
        dailySalary,
        presentDays: counts.presentDays,
        absentDays: counts.absentDays,
        halfDays: counts.halfDays,
        paidLeaveDays: counts.paidLeaves,
        otherLeaveDays: counts.otherLeaves,
        paidDays,
        grossPay,
        overtimeHours: overtimeHours.get(String(employee._id)) || 0,
      };
    })
    .map((line) => {
      if (!wageRatesOption) return line;
      const row = wageRegisterRow(line, wageRatesOption);
      return {
        ...line,
        dailyWage: row.dailyWage,
        wages: row.wages,
        overtimeRate: row.overtimeRate,
        overtimeWages: row.overtimeWages,
        bonus: row.bonus,
        totalWages: row.totalWages,
        epf: row.epf,
        esi: row.esi,
        netPay: row.grossPayment,
      };
    })
    .sort(compareBySkillCategory);
}

async function calculatePayroll(user, options = {}) {
  const organizationId = await resolveOrganizationId(user, options.organizationId);
  const { fromDate, toDate } = options;
  if (!isValidDate(fromDate) || !isValidDate(toDate)) {
    throw httpError(400, 'Enter a valid payroll date range.');
  }
  if (fromDate > toDate) throw httpError(400, 'The start date must be on or before the end date.');

  let employees;
  let attendance;
  const organizationDetailsById = new Map();

  if (options.locationId) {
    if (!organizationId) throw httpError(400, 'A valid organization id is required for location payroll.');
    if (!mongoose.isValidObjectId(options.locationId)) throw httpError(400, 'Invalid location id.');
    const location = await Location.findOne({ _id: options.locationId, organizationId }).lean();
    if (!location) throw httpError(404, 'Location not found for this organization.');

    const organizationsPromise = user.role === 'admin'
      ? leanQuery(User.find({ role: 'organization', _id: organizationId }), ORGANIZATION_PAYROLL_SELECT)
      : Promise.resolve([]);
    const locationEmployees = await leanQuery(Employee.find({
      organizationId,
      locationId: options.locationId,
      ...employeeDesignationMongoFilter(location),
    }), EMPLOYEE_PAYROLL_SELECT);
    const locationEmployeeIds = locationEmployees.map((employee) => employee._id);
    const [locationAttendance, organizations] = await Promise.all([
      leanQuery(Attendance.find({
        date: { $gte: fromDate, $lte: toDate },
        organizationId,
        employeeId: { $in: locationEmployeeIds },
      }), ATTENDANCE_PAYROLL_SELECT),
      organizationsPromise,
    ]);
    attendance = locationAttendance;
    employees = locationEmployees;
    for (const organization of organizations) organizationDetailsById.set(String(organization._id), organization);
  } else {
    const attendanceFilter = { date: { $gte: fromDate, $lte: toDate } };
    if (organizationId) attendanceFilter.organizationId = organizationId;
    const organizationsPromise = user.role === 'admin'
      ? leanQuery(
        User.find({ role: 'organization', ...(organizationId ? { _id: organizationId } : {}) }),
        ORGANIZATION_PAYROLL_SELECT,
      )
      : Promise.resolve([]);
    const [loadedAttendance, organizations] = await Promise.all([
      leanQuery(Attendance.find(attendanceFilter), ATTENDANCE_PAYROLL_SELECT),
      organizationsPromise,
    ]);
    attendance = loadedAttendance;
    const attendanceEmployeeIds = [...new Set(attendance.map(({ employeeId }) => String(employeeId)))];
    const employeeConditions = organizationId ? [{ organizationId }] : [{ organizationId: { $ne: null } }];
    if (attendanceEmployeeIds.length > 0) employeeConditions.push({ _id: { $in: attendanceEmployeeIds } });
    employees = await leanQuery(Employee.find({ $or: employeeConditions }), EMPLOYEE_PAYROLL_SELECT);
    for (const organization of organizations) organizationDetailsById.set(String(organization._id), organization);
  }

  const employeesById = new Map(employees.map((employee) => [String(employee._id), employee]));
  const attendanceByEmployee = buildAttendanceByEmployee(attendance, employeesById);
  const payableEmployees = employees.filter((employee) => (
    employee.status !== 'disabled' || attendanceByEmployee.has(String(employee._id))
  ));
  const [overtimeHours, skillLookup] = await Promise.all([
    overtimeHoursByEmployee(payableEmployees, organizationId, fromDate, toDate),
    loadSkillPayLookup(payableEmployees),
  ]);
  const lines = payrollLinesForEmployees(
    user,
    payableEmployees,
    attendanceByEmployee,
    overtimeHours,
    organizationDetailsById,
    options.wageRates,
    skillLookup,
  );

  const selectedIds = parseEmployeeIds(options.employeeIds);
  const search = typeof options.search === 'string' ? options.search.trim().slice(0, 100) : '';
  const pattern = search ? new RegExp(escapeRegex(search), 'i') : null;
  const matchingLines = lines.filter((line) => (
    (!options.attendanceOnly || attendanceByEmployee.has(line.employeeId))
    && (!selectedIds || selectedIds.has(line.employeeId))
    && (!pattern || [line.employeeName, line.employeeEmail, line.designation, line.organizationName].some((value) => pattern.test(value || '')))
  ));

  const totalsByCurrency = new Map();
  const netTotalsByCurrency = new Map();
  const summary = { employees: matchingLines.length, presentDays: 0, absentDays: 0, paidDays: 0 };
  for (const line of matchingLines) {
    totalsByCurrency.set(line.currency, (totalsByCurrency.get(line.currency) || 0) + line.grossPay);
    if (options.wageRates) netTotalsByCurrency.set(line.currency, (netTotalsByCurrency.get(line.currency) || 0) + line.netPay);
    summary.presentDays += line.presentDays;
    summary.absentDays += line.absentDays;
    summary.paidDays += line.paidDays;
  }

  const result = {
    fromDate,
    toDate,
    paidStatuses: Object.keys(PAID_DAY_VALUE),
    lines: matchingLines,
    summary,
    totals: [...totalsByCurrency.entries()].map(([currency, total]) => ({
      currency,
      total: Math.round((total + Number.EPSILON) * 100) / 100,
    })),
    ...(options.wageRates ? {
      rates: options.wageRates,
      netTotals: [...netTotalsByCurrency.entries()].map(([currency, total]) => ({ currency, total })),
    } : {}),
  };

  if (options.page === undefined) return result;
  const limit = Math.min(positiveInteger(options.limit, PAYROLL_PAGE_SIZE), MAX_PAYROLL_PAGE_SIZE);
  const totalPages = Math.max(1, Math.ceil(matchingLines.length / limit));
  const page = Math.min(positiveInteger(options.page, 1), totalPages);
  return {
    ...result,
    lines: matchingLines.slice((page - 1) * limit, page * limit),
    pagination: { page, limit, total: matchingLines.length, totalPages },
  };
}

/**
 * Same per-location lines as calculatePayroll({ locationId }), loaded with shared employee/attendance queries.
 * Returns Map<locationId, lines[]>.
 */
async function calculatePayrollForLocations(user, locations, fromDate, toDate, options = {}) {
  const linesByLocation = new Map();
  if (!locations.length) return linesByLocation;

  const locationById = new Map(locations.map((location) => [String(location._id), location]));
  const locationIds = locations.map((location) => location._id);
  const organizationIds = [...new Set(locations.map((location) => String(location.organizationId)).filter(Boolean))];

  const [rawEmployees, attendance, organizations] = await Promise.all([
    leanQuery(Employee.find({
      locationId: { $in: locationIds },
      organizationId: { $in: organizationIds },
    }), EMPLOYEE_PAYROLL_SELECT),
    leanQuery(Attendance.find({
      date: { $gte: fromDate, $lte: toDate },
      organizationId: { $in: organizationIds },
    }), ATTENDANCE_PAYROLL_SELECT),
    user.role === 'admin'
      ? leanQuery(User.find({ role: 'organization', _id: { $in: organizationIds } }), ORGANIZATION_PAYROLL_SELECT)
      : Promise.resolve([]),
  ]);

  const organizationDetailsById = new Map(organizations.map((organization) => [String(organization._id), organization]));
  const employeesByLocation = new Map(locations.map((location) => [String(location._id), []]));
  for (const employee of rawEmployees) {
    const locationId = String(employee.locationId || '');
    const location = locationById.get(locationId);
    if (!location) continue;
    if (String(employee.organizationId) !== String(location.organizationId)) continue;
    if (!matchesLocationDesignation(employee, location)) continue;
    employeesByLocation.get(locationId).push(employee);
  }

  const employees = [...employeesByLocation.values()].flat();
  const employeesById = new Map(employees.map((employee) => [String(employee._id), employee]));
  const [overtimeHours, skillLookup] = await Promise.all([
    overtimeHoursByEmployee(employees, null, fromDate, toDate),
    loadSkillPayLookup(employees),
  ]);
  const attendanceByEmployeeAll = buildAttendanceByEmployee(attendance, employeesById);

  for (const location of locations) {
    const locationId = String(location._id);
    const locationEmployees = employeesByLocation.get(locationId) || [];
    const locationEmployeeIds = new Set(locationEmployees.map((employee) => String(employee._id)));
    const attendanceByEmployee = new Map();
    for (const [employeeId, byMonth] of attendanceByEmployeeAll) {
      if (locationEmployeeIds.has(employeeId)) attendanceByEmployee.set(employeeId, byMonth);
    }
    let lines = payrollLinesForEmployees(
      user,
      locationEmployees,
      attendanceByEmployee,
      overtimeHours,
      organizationDetailsById,
      options.wageRates,
      skillLookup,
    );
    if (options.attendanceOnly) {
      lines = lines.filter((line) => attendanceByEmployee.has(line.employeeId));
    }
    linesByLocation.set(locationId, lines);
  }

  return linesByLocation;
}

const MONTH_NAMES = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];

function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Nearest whole-rupee rounding (half up: 1559.49 -> 1559, 1559.50 -> 1560). */
function roundRupee(value) {
  const num = Number(value) || 0;
  return num < 0
    ? -Math.floor(-num + 0.5 + Number.EPSILON)
    : Math.floor(num + 0.5 + Number.EPSILON);
}

function rate(settings, field) {
  const value = Number(settings[field]);
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function wageRates(settings) {
  return {
    bonusRate: rate(settings, 'bonusRate'),
    bonusWageCeiling: rate(settings, 'bonusWageCeiling'),
    epfRate: rate(settings, 'epfRate'),
    epfWageCeiling: rate(settings, 'epfWageCeiling'),
    esiRate: rate(settings, 'esiRate'),
    esiWageCeiling: rate(settings, 'esiWageCeiling'),
    overtimeHoursPerDay: rate(settings, 'overtimeHoursPerDay') || 8,
    overtimeRateMultiplier: String(settings.overtimeRateMultiplier ?? '').trim() === '' ? 1 : rate(settings, 'overtimeRateMultiplier'),
  };
}

/** Payroll with the same bonus, EPF, ESI and net pay as the location FORM XVII register. */
async function calculatePayrollWithDeductions(user, options = {}) {
  const settings = await getSettingsFor('wageRegister', String(options.toDate || '').slice(0, 7));
  return calculatePayroll(user, { ...options, wageRates: wageRates(settings) });
}

/**
 * Builds one FORM XVII row using nearest whole-rupee rounding on employee salary amounts.
 * Gross payment is strictly computed from the finalized rounded row values:
 *   grossPayment = totalWages - epf - esi
 * Overtime pays each hour at (daily wage ÷ normal hours) × the overtime rate. It is added to the total wages and
 * counts for ESI, but not for bonus or EPF, which are on the regular wages only.
 */
function wageRegisterRow(line, rates) {
  const dailyWage = line.dailySalary > 0 ? line.dailySalary : round2(line.basicPay + line.dearnessAllowance);
  const workingDays = line.paidDays;
  const wages = round2(dailyWage * workingDays);
  const overtimeHours = Number(line.overtimeHours) || 0;
  const hoursPerDay = rates.overtimeHoursPerDay > 0 ? rates.overtimeHoursPerDay : 8;
  const multiplier = rates.overtimeRateMultiplier ?? 1;
  const overtimeRate = round2((dailyWage / hoursPerDay) * multiplier);
  const overtimeWages = round2(overtimeHours * overtimeRate);
  const washingAllowance = round2(Number(line.dearnessAllowance) || 0);
  const bonusBase = rates.bonusWageCeiling > 0 ? Math.min(wages, rates.bonusWageCeiling) : wages;
  const bonusRaw = line.bonusApplicable !== false ? (bonusBase * rates.bonusRate) / 100 : 0;
  const bonus = round2(bonusRaw);
  const totalWagesRaw = wages + bonusRaw + overtimeWages;
  const totalWages = roundRupee(totalWagesRaw);
  const epfBase = rates.epfWageCeiling > 0 ? Math.min(wages, rates.epfWageCeiling) : wages;
  const epfRaw = line.epfoApplicable ? (epfBase * rates.epfRate) / 100 : 0;
  const epf = roundRupee(epfRaw);
  const esiWages = wages + overtimeWages;
  const esiBase = rates.esiWageCeiling > 0 ? Math.min(esiWages, rates.esiWageCeiling) : esiWages;
  const esiRaw = line.esicApplicable ? (esiBase * rates.esiRate) / 100 : 0;
  const esi = roundRupee(esiRaw);
  const grossPayment = totalWages - epf - esi;
  return {
    employeeId: line.employeeId,
    employeeName: line.employeeName,
    parentName: line.parentName,
    post: line.skillCategory || line.designation,
    workingDays,
    dailyWage,
    wages,
    overtimeHours,
    overtimeRate,
    overtimeWages,
    washingAllowance,
    bonus,
    totalWages,
    epf,
    esi,
    grossPayment,
    raw: { bonus: bonusRaw, totalWages: totalWagesRaw, epf: epfRaw, esi: esiRaw },
  };
}

async function calculateWageRegister(user, options = {}) {
  const month = typeof options.month === 'string' ? options.month : '';
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw httpError(400, 'Select a valid month.');
  if (!options.locationId) throw httpError(400, 'Select a location for the wage register.');
  const organizationId = await resolveOrganizationId(user, options.organizationId);
  if (!organizationId) throw httpError(400, 'A valid organization id is required for location payroll.');
  if (!mongoose.isValidObjectId(options.locationId)) throw httpError(400, 'Invalid location id.');

  const [year, monthNumber] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const fromDate = `${month}-01`;
  const toDate = `${month}-${String(lastDay).padStart(2, '0')}`;

  const [payroll, location, organization, settings] = await Promise.all([
    calculatePayroll(user, { organizationId, locationId: options.locationId, fromDate, toDate }),
    Location.findOne({ _id: options.locationId, organizationId }).lean(),
    User.findOne({ _id: organizationId, role: 'organization' }).select('organizationName address area').lean(),
    getSettingsFor('wageRegister', month),
  ]);
  if (!location) throw httpError(404, 'Location not found for this organization.');

  const rates = wageRates(settings);
  const nameCounts = new Map();
  for (const line of payroll.lines) {
    const key = line.employeeName.trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
  }
  const rows = payroll.lines.map((line, index) => {
    const { raw, ...row } = wageRegisterRow(line, rates);
    return {
      ...row,
      serial: index + 1,
      showParentName: Boolean(row.parentName) && nameCounts.get(line.employeeName.trim().toLowerCase()) > 1,
      _raw: raw,
    };
  });

  // Sum totals strictly from the finalized rounded employee rows so grand totals always reconcile.
  const totals = rows.reduce((sum, row) => ({
    workingDays: sum.workingDays + row.workingDays,
    wages: sum.wages + row.wages,
    overtimeHours: sum.overtimeHours + row.overtimeHours,
    overtimeWages: sum.overtimeWages + row.overtimeWages,
    washingAllowance: sum.washingAllowance + row.washingAllowance,
    bonus: sum.bonus + row.bonus,
    totalWages: sum.totalWages + row.totalWages,
    epf: sum.epf + row.epf,
    esi: sum.esi + row.esi,
    grossPayment: sum.grossPayment + row.grossPayment,
  }), { workingDays: 0, wages: 0, overtimeHours: 0, overtimeWages: 0, washingAllowance: 0, bonus: 0, totalWages: 0, epf: 0, esi: 0, grossPayment: 0 });
  const publicRows = rows.map(({ _raw, ...row }) => row);

  const limit = Math.min(positiveInteger(options.limit, publicRows.length || 1), MAX_PAYROLL_PAGE_SIZE);
  const totalPages = options.page === undefined ? 1 : Math.max(1, Math.ceil(publicRows.length / limit));
  const page = options.page === undefined ? 1 : Math.min(positiveInteger(options.page, 1), totalPages);

  return {
    month,
    fromDate,
    toDate,
    periodLabel: `${MONTH_NAMES[monthNumber - 1]}-${year}`,
    header: {
      title: settings.title,
      formTitle: settings.formTitle,
      contractorName: settings.contractorName,
      note: applyAreaClass(settings.note, organization?.area),
      signatoryCompany: settings.signatoryCompany,
      signatoryTitle: settings.signatoryTitle,
      signatureImage: settings.signatureImage,
      organizationName: organization?.organizationName || '',
      workName: location.workName || '',
      address: organization?.address || '',
      opNumber: location.opNumber || '',
    },
    rates,
    rows: options.page === undefined ? publicRows : publicRows.slice((page - 1) * limit, page * limit),
    totals: {
      employees: rows.length,
      workingDays: totals.workingDays,
      wages: round2(totals.wages),
      ...(totals.overtimeHours > 0 ? { overtimeHours: round2(totals.overtimeHours), overtimeWages: round2(totals.overtimeWages) } : {}),
      ...(totals.washingAllowance > 0 ? { washingAllowance: round2(totals.washingAllowance) } : {}),
      bonus: roundRupee(totals.bonus),
      totalWages: totals.totalWages,
      epf: totals.epf,
      esi: totals.esi,
      grossPayment: totals.grossPayment,
    },
    pagination: { page, limit: options.page === undefined ? publicRows.length : limit, total: publicRows.length, totalPages },
  };
}

const MAX_OVERTIME_HOURS = 400;

function currentMonthIn(timeZone) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
  }
}

/** Sets the overtime hours of one employee on a location's wage register for a month; 0 removes them. */
async function setOvertimeHours(user, input = {}) {
  if (user.role !== 'admin') throw httpError(403, 'Only admins can enter overtime.');
  const { month } = input;
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw httpError(400, 'Select a valid month.');
  if (month > currentMonthIn(input.timeZone)) throw httpError(400, 'Overtime cannot be entered for a future month.');
  if (!mongoose.isValidObjectId(input.employeeId)) throw httpError(400, 'Invalid employee id.');
  if (!mongoose.isValidObjectId(input.locationId)) throw httpError(400, 'Invalid location id.');
  const organizationId = await resolveOrganizationId(user, input.organizationId);
  if (!organizationId) throw httpError(400, 'A valid organization id is required.');

  const text = String(input.hours ?? '').trim();
  const hours = text === '' ? 0 : Number(text);
  if (!/^\d+(\.\d{1,2})?$/.test(text || '0') || hours > MAX_OVERTIME_HOURS) {
    throw httpError(400, `Overtime must be a number of hours between 0 and ${MAX_OVERTIME_HOURS}, with up to 2 decimals.`);
  }
  const employee = await Employee.findOne({ _id: input.employeeId, organizationId, locationId: input.locationId }).select('_id name').lean();
  if (!employee) throw httpError(404, 'Employee not found on this location.');

  const filter = { employeeId: employee._id, month };
  if (hours === 0) {
    await Overtime.deleteOne(filter);
  } else {
    await Overtime.findOneAndUpdate(
      filter,
      { $set: { organizationId, locationId: input.locationId, hours, updatedBy: user.id } },
      { upsert: true, runValidators: true, setDefaultsOnInsert: true },
    );
  }
  return { employeeId: String(employee._id), month, hours };
}

function monthRange(month) {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw httpError(400, 'Select a valid month.');
  const [year, monthNumber] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return { year, monthNumber, fromDate: `${month}-01`, toDate: `${month}-${String(lastDay).padStart(2, '0')}` };
}

function parseLocationIds(value) {
  if (value === undefined || value === null || value === '') return null;
  const ids = [...new Set((Array.isArray(value) ? value : String(value).split(','))
    .map((id) => String(id).trim())
    .filter(Boolean))];
  if (ids.length > 500) throw httpError(400, 'Select 500 locations or fewer.');
  if (ids.some((id) => !mongoose.isValidObjectId(id))) throw httpError(400, 'Invalid location id.');
  return ids;
}

/** Bank transfer list for a month: one row per paid employee, amount = FORM XVII net payment (column N). */
async function calculateBankPayments(user, options = {}) {
  if (user.role !== 'admin') throw httpError(403, 'Only admins can prepare bank payment letters.');
  const { year, monthNumber, fromDate, toDate } = monthRange(options.month);
  const locationIds = parseLocationIds(options.locationIds);
  if (options.locationId && !options.organizationId) throw httpError(400, 'Select an organization for this location.');

  const organizationId = await resolveOrganizationId(user, options.organizationId);
  if (options.locationId && !mongoose.isValidObjectId(options.locationId)) throw httpError(400, 'Invalid location id.');
  const locationFilter = {};
  if (organizationId) locationFilter.organizationId = organizationId;
  if (options.locationId) locationFilter._id = options.locationId;
  else if (locationIds) locationFilter._id = { $in: locationIds };

  const [locations, organizations, wageSettings, letter] = await Promise.all([
    leanQuery(Location.find(locationFilter), '_id organizationId workName name designation designations posts'),
    User.find({ role: 'organization', ...(organizationId ? { _id: organizationId } : {}) }).select('_id organizationName').lean(),
    getSettingsFor('wageRegister', options.month),
    getSettingsFor('bankLetter'),
  ]);
  if (options.locationId && locations.length === 0) throw httpError(404, 'Location not found for this organization.');
  const rates = wageRates(wageSettings);
  const organizationNames = new Map(organizations.map((organization) => [String(organization._id), organization.organizationName || '']));

  // Same employees and amounts as each location's FORM XVII register (column N),
  // computed once across all locations instead of one full payroll query per location.
  const eligibleLocations = locations.filter((location) => organizationNames.has(String(location.organizationId)));
  const linesByLocation = await calculatePayrollForLocations(user, eligibleLocations, fromDate, toDate);
  const registers = eligibleLocations.map((location) => {
    const lines = linesByLocation.get(String(location._id)) || [];
    return lines.map((line) => ({ line, location, amount: wageRegisterRow(line, rates).grossPayment }));
  });

  const allRows = registers
    .flat()
    .filter(({ amount }) => amount > 0)
    .sort((left, right) => (
      (organizationNames.get(String(left.location.organizationId)) || '').localeCompare(organizationNames.get(String(right.location.organizationId)) || '')
      || (left.location.workName || left.location.name || '').localeCompare(right.location.workName || right.location.name || '')
      || left.line.employeeName.localeCompare(right.line.employeeName)
    ))
    .map(({ line, location, amount }, index) => ({
      serial: index + 1,
      employeeId: line.employeeId,
      employeeName: line.employeeName,
      organizationId: String(location.organizationId),
      locationId: String(location._id),
      organizationName: organizationNames.get(String(location.organizationId)) || '',
      locationName: location.workName || location.name || '',
      designation: line.designation,
      workingDays: line.paidDays,
      accountHolder: line.bankAccountHolder,
      accountNumber: line.bankAccountNumber,
      ifsc: line.bankRoutingCode,
      bankName: line.bankName,
      bankBranch: line.bankBranch,
      amount,
      missingBankDetails: !line.bankAccountNumber || !line.bankRoutingCode || !line.bankName,
    }));

  const search = typeof options.search === 'string' ? options.search.trim().slice(0, 100) : '';
  const pattern = search ? new RegExp(escapeRegex(search), 'i') : null;
  const employeeIds = parseEmployeeIds(options.employeeIds);
  const rows = allRows.filter((row) => {
    if (employeeIds && !employeeIds.has(String(row.employeeId))) return false;
    if (!pattern) return true;
    return [row.employeeName, row.designation, row.accountNumber, row.ifsc, row.bankName, row.organizationName, row.locationName]
      .some((value) => pattern.test(value || ''));
  });

  const summary = {
    employees: rows.length,
    total: rows.reduce((sum, row) => sum + row.amount, 0),
    missingBankDetails: rows.filter((row) => row.missingBankDetails).length,
    banks: new Set(rows.map((row) => row.bankName.trim().toUpperCase()).filter(Boolean)).size,
  };

  const monthLabel = `${MONTH_NAMES[monthNumber - 1].slice(0, 3)}-${year}`;
  const result = {
    month: options.month,
    fromDate,
    toDate,
    periodLabel: `${MONTH_NAMES[monthNumber - 1]}-${year}`,
    referencePrefix: `${letter.refPrefix}/ ${monthLabel}/`,
    letter,
    rows,
    summary,
  };
  if (options.page === undefined) return result;
  const limit = Math.min(positiveInteger(options.limit, PAYROLL_PAGE_SIZE), MAX_PAYROLL_PAGE_SIZE);
  const totalPages = Math.max(1, Math.ceil(rows.length / limit));
  const page = Math.min(positiveInteger(options.page, 1), totalPages);
  return { ...result, rows: rows.slice((page - 1) * limit, page * limit), pagination: { page, limit, total: rows.length, totalPages } };
}

module.exports = {
  calculateBankPayments,
  calculatePayrollForLocations,
  monthRange,
  parseLocationIds,
  calculatePayroll,
  calculatePayrollWithDeductions,
  calculateWageRegister,
  roundRupee,
  setOvertimeHours,
  wageRates,
  wageRegisterRow,
};