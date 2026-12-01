const dns = require('dns');
const mongoose = require('mongoose');

// mongodb+srv needs SRV lookups, which fail when Node falls back to a loopback resolver (common on Windows).
function ensureSrvResolvable(uri) {
  if (!uri.startsWith('mongodb+srv://')) return;
  const servers = dns.getServers();
  const onlyLoopback = servers.length === 0 || servers.every((s) => s.startsWith('127.') || s === '::1');
  if (onlyLoopback) dns.setServers((process.env.DNS_SERVERS || '8.8.8.8,1.1.1.1').split(','));
}

async function removeLegacyAttendanceIndex() {
  const Attendance = require('../models/Attendance');
  await Attendance.init();
  const indexes = await Attendance.collection.indexes();
  const legacyIndex = indexes.find(({ key, unique }) => (
    unique
    && key.employee === 1
    && key.date === 1
    && key.employeeId === undefined
  ));

  if (legacyIndex) await Attendance.collection.dropIndex(legacyIndex.name);
}

/** Drop the old org+email unique index so blank emails can repeat; Employee.syncIndexes recreates the partial one. */
async function syncEmployeeEmailIndex() {
  const Employee = require('../models/Employee');
  await Employee.init();
  const indexes = await Employee.collection.indexes();
  const legacyEmailUnique = indexes.find(({ key, unique, partialFilterExpression }) => (
    unique
    && key.organizationId === 1
    && key.email === 1
    && !partialFilterExpression
  ));
  if (legacyEmailUnique) await Employee.collection.dropIndex(legacyEmailUnique.name);
  try {
    await Employee.syncIndexes();
  } catch (error) {
    // Same index name with different options can linger on Atlas; drop and recreate once.
    const indexes = await Employee.collection.indexes();
    const conflict = indexes.find((index) => index.name === 'organizationId_1_email_1');
    if (conflict) await Employee.collection.dropIndex('organizationId_1_email_1');
    await Employee.syncIndexes();
    console.warn(`Employee email index repaired: ${error.message}`);
  }
}

async function connectDatabase() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    return false;
  }

  ensureSrvResolvable(uri);
  await mongoose.connect(uri);
  await removeLegacyAttendanceIndex();
  await syncEmployeeEmailIndex();
  return true;
}

module.exports = { connectDatabase };