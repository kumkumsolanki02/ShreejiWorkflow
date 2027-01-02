const mongoose = require('mongoose');
const Attendance = require('../models/Attendance');
const AttendanceSheetDraft = require('../models/AttendanceSheetDraft');
const Employee = require('../models/Employee');
const Location = require('../models/Location');
const User = require('../models/User');
const { STATUS_CODES } = require('../utils/attendanceStatus');
const { canMarkAttendanceOn, hasJoinedBy } = require('../utils/employeeStatus');
const { httpError } = require('../utils/httpError');
const { employeeDesignationMongoFilter } = require('../utils/locationPosts');

const SHEET_MARKS = new Set(['P', 'A', 'HD', 'L', 'PL', 'CL', 'SL', 'WO', 'H', '']);
const CODE_TO_STATUS = Object.fromEntries(
  Object.entries(STATUS_CODES).map(([status, code]) => [code, status]),
);
const MAX_EMPLOYEES = 1000;

function currentDateInTimeZone(timeZone = 'Asia/Kolkata') {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

async function resolveSheetScope(user, input) {
  const month = typeof input.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(input.month) ? input.month : '';
  if (!month) throw httpError(400, 'Select a valid sheet month.');
  if (!mongoose.isValidObjectId(input.locationId)) throw httpError(400, 'A valid location id is required.');

  let organizationId = user.id;
  if (user.role === 'admin') {
    if (!mongoose.isValidObjectId(input.organizationId)) throw httpError(400, 'A valid organization id is required.');
    const organization = await User.exists({ _id: input.organizationId, role: 'organization' });
    if (!organization) throw httpError(404, 'Organization not found.');
    organizationId = String(input.organizationId);
  }

  const location = await Location.findOne({ _id: input.locationId, organizationId }).lean();
  if (!location) throw httpError(404, 'Location not found for this organization.');
  return { organizationId, locationId: String(input.locationId), month, location };
}

function sanitizeMarks(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw httpError(400, 'Sheet marks must be an object.');
  const entries = Object.entries(input);
  if (entries.length > MAX_EMPLOYEES) throw httpError(400, 'Too many employees in this sheet.');

  const marks = {};
  for (const [employeeId, days] of entries) {
    if (!mongoose.isValidObjectId(employeeId)) throw httpError(400, 'Sheet contains an invalid employee id.');
    if (!Array.isArray(days) || days.length > 31 || days.some((mark) => !SHEET_MARKS.has(mark))) {
      throw httpError(400, 'Sheet contains an invalid attendance mark.');
    }
    marks[employeeId] = days;
  }
  return marks;
}

function publicSheet(sheet, scope, syncStats = null) {
  return {
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    month: scope.month,
    marks: sheet?.marks || {},
    updatedAt: sheet?.updatedAt || null,
    ...(syncStats ? syncStats : {}),
  };
}

/** Syncs non-blank marks from the organization attendance sheet into the real Attendance collection. */
async function syncMarksToAttendance(user, scope, marks, timeZone) {
  const employeeIds = Object.keys(marks);
  if (employeeIds.length === 0) return { synced: 0 };

  const [year, monthNumber] = scope.month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const today = currentDateInTimeZone(timeZone || 'Asia/Kolkata');

  const employees = await Employee.find({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    _id: { $in: employeeIds },
    ...employeeDesignationMongoFilter(scope.location),
  }).select('_id status disabledOn dateOfJoining').lean();
  const employeesById = new Map(employees.map((employee) => [String(employee._id), employee]));

  const ops = [];
  let skippedFutureDays = 0;
  let skippedBlocked = 0;
  let skippedNotJoined = 0;

  for (const [employeeId, days] of Object.entries(marks)) {
    const employee = employeesById.get(employeeId);
    if (!employee) continue;

    for (let dayIndex = 0; dayIndex < Math.min(days.length, daysInMonth); dayIndex += 1) {
      const code = days[dayIndex];
      const status = CODE_TO_STATUS[code];
      if (!status) continue;

      const date = `${scope.month}-${String(dayIndex + 1).padStart(2, '0')}`;
      if (date > today) {
        skippedFutureDays += 1;
        continue;
      }
      if (!hasJoinedBy(employee, date)) {
        skippedNotJoined += 1;
        continue;
      }
      if (!canMarkAttendanceOn(employee, date)) {
        skippedBlocked += 1;
        continue;
      }

      ops.push({
        updateOne: {
          filter: {
            organizationId: scope.organizationId,
            employeeId: employee._id,
            date,
          },
          update: {
            $set: {
              status,
              markedBy: user.id,
              source: 'manual',
              uploadId: null,
              sourceMark: '',
            },
          },
          upsert: true,
        },
      });
    }
  }

  if (ops.length > 0) {
    await Attendance.bulkWrite(ops, { ordered: false });
  }

  return {
    synced: ops.length,
    ...(skippedFutureDays > 0 ? { skippedFutureDays } : {}),
    ...(skippedBlocked > 0 ? { skippedBlocked } : {}),
    ...(skippedNotJoined > 0 ? { skippedNotJoined } : {}),
  };
}

async function getAttendanceSheet(user, input = {}) {
  const scope = await resolveSheetScope(user, input);
  const queryScope = { organizationId: scope.organizationId, locationId: scope.locationId, month: scope.month };
  const sheet = await AttendanceSheetDraft.findOne(queryScope).lean();
  return publicSheet(sheet, queryScope);
}

async function saveAttendanceSheet(user, input = {}) {
  const scope = await resolveSheetScope(user, input);
  const queryScope = { organizationId: scope.organizationId, locationId: scope.locationId, month: scope.month };
  const marks = sanitizeMarks(input.marks);
  const sheet = await AttendanceSheetDraft.findOneAndUpdate(
    queryScope,
    { $set: { marks, updatedBy: user.id } },
    { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true, runValidators: true },
  ).lean();
  const syncStats = await syncMarksToAttendance(user, scope, marks, input.timeZone);
  return publicSheet(sheet, queryScope, syncStats);
}

async function clearAttendanceSheet(user, input = {}) {
  const scope = await resolveSheetScope(user, input);
  const queryScope = { organizationId: scope.organizationId, locationId: scope.locationId, month: scope.month };
  const [year, monthNumber] = scope.month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const fromDate = `${scope.month}-01`;
  const toDate = `${scope.month}-${String(daysInMonth).padStart(2, '0')}`;

  const employeeIds = await Employee.find({
    organizationId: scope.organizationId,
    locationId: scope.locationId,
    ...employeeDesignationMongoFilter(scope.location),
  }).distinct('_id');

  const [, attendanceResult] = await Promise.all([
    AttendanceSheetDraft.deleteOne(queryScope),
    employeeIds.length > 0
      ? Attendance.deleteMany({
        organizationId: scope.organizationId,
        employeeId: { $in: employeeIds },
        date: { $gte: fromDate, $lte: toDate },
      })
      : Promise.resolve({ deletedCount: 0 }),
  ]);

  return publicSheet(null, queryScope, { clearedAttendance: attendanceResult.deletedCount || 0 });
}

module.exports = { clearAttendanceSheet, getAttendanceSheet, saveAttendanceSheet };
