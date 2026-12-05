// Extract names from ECR PDF and create ~4 employees per existing location.
// Run: node src/scripts/seed-ecr-employees.js --yes
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const pdf = require('pdf-parse');
const User = require('../models/User');
const Location = require('../models/Location');
const Employee = require('../models/Employee');
const MasterData = require('../models/MasterData');
const { createEmployee } = require('../services/employeeService');

const PDF_PATH = path.resolve(
  process.env.ECR_PDF_PATH
  || 'C:/Users/RBCOMPUTER/.cursor/projects/c-Users-RBCOMPUTER-Desktop-ShreejiWorkflow-ShreejiWorkflow/attachments/5da13202-9730-4666-8bcb-0e751aee657a/Ecr_shreejicare_tekar_october_2026_one_1.pdf',
);

const PER_LOCATION = 4;

const BANKS = [
  { name: 'State Bank of India', branch: 'Main Branch', ifsc: 'SBIN0001201' },
  { name: 'Punjab National Bank', branch: 'City Branch', ifsc: 'PUNB0123400' },
  { name: 'HDFC Bank', branch: 'Market Branch', ifsc: 'HDFC0003456' },
  { name: 'Bank of Baroda', branch: 'Station Road', ifsc: 'BARB0NASIRA' },
];

function pad(value, length) {
  return String(value).padStart(length, '0');
}

function slug(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '') || 'worker';
}

function titleCaseName(raw) {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

function guessParentName(name) {
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0]} ${parts[parts.length - 1]}`;
  return `${name} Parent`;
}

async function extractMembers(pdfPath) {
  const buffer = fs.readFileSync(pdfPath);
  const { text } = await pdf(buffer);
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const uanRe = /^10\d{10}$/;
  const members = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const next = lines[i + 1] || '';
    const nameLine = lines[i + 2] || '';
    if (/^\d+$/.test(line) && uanRe.test(next) && /^[A-Z][A-Z .'-]+$/.test(nameLine) && nameLine.length > 2) {
      members.push({
        serial: Number(line),
        uan: next,
        name: titleCaseName(nameLine),
      });
    }
  }
  const seen = new Set();
  return members.filter((member) => {
    if (seen.has(member.uan)) return false;
    seen.add(member.uan);
    return true;
  });
}

function employeeInput(organizationId, location, member, serial, employmentType, skillCategory) {
  const bank = BANKS[serial % BANKS.length];
  const emailName = slug(member.name);
  return {
    organizationId,
    locationId: String(location._id),
    name: member.name,
    email: `${emailName}.${member.uan.slice(-4)}.${serial}@shreeji.local`,
    phone: `+91 9${pad(710000000 + serial * 1373, 9)}`,
    dateOfBirth: `${1976 + (serial % 22)}-${pad((serial % 12) + 1, 2)}-${pad((serial % 27) + 1, 2)}`,
    parentName: guessParentName(member.name),
    aadhaarNumber: `${4 + (serial % 5)}${pad(62000000000 + serial * 7919, 11)}`,
    aadhaarConsent: true,
    establishmentLin: `RJUDR${pad(1575400 + serial, 7)}`,
    uan: member.uan,
    // Placeholder only — real ESIC IP must be synced from the ESIC PDF (never invent IPs).
    esicNumber: '',
    designation: location.designation,
    employmentType,
    skillCategory,
    dateOfJoining: `2024-${pad((serial % 12) + 1, 2)}-${pad((serial % 27) + 1, 2)}`,
    dearnessAllowance: 20 + (serial % 4) * 10,
    otherAllowanceAmount: 10,
    otherAllowances: 'Washing allowance',
    epfoApplicable: true,
    esicApplicable: true,
    department: location.workName,
    jobTitle: location.designation,
    address: location.address || `${location.name}`,
    duties: `${location.designation} duties at ${location.name}`,
    otherInformation: `Seeded from ECR UAN ${member.uan}`,
    bankName: bank.name,
    bankBranch: bank.branch,
    bankAccountHolder: member.name,
    bankAccountNumber: `3${pad(3300000000 + serial * 7331, 10)}`,
    bankRoutingCode: bank.ifsc,
    currency: 'INR',
  };
}

async function main() {
  if (!process.argv.includes('--yes')) {
    throw new Error('Run with --yes to create employees from the ECR PDF.');
  }
  if (process.env.NODE_ENV === 'production') throw new Error('Demo data cannot be seeded in production.');
  if (!process.env.MONGODB_URI) throw new Error('Set MONGODB_URI before seeding.');
  if (!fs.existsSync(PDF_PATH)) throw new Error(`PDF not found: ${PDF_PATH}`);

  await mongoose.connect(process.env.MONGODB_URI);
  const adminDoc = await User.findOne({ role: 'admin', status: 'active' }).lean();
  if (!adminDoc) throw new Error('No active admin account found.');
  const admin = { role: 'admin', id: String(adminDoc._id), name: adminDoc.name, email: adminDoc.email };

  const employmentTypes = await MasterData.find({ type: 'employmentType', status: 'active' }).select('name').lean();
  // Semi-Skilled currently has rates for all government type/area pairs used by these orgs.
  const skill = await MasterData.findOne({ type: 'skillCategory', name: 'Semi-Skilled', status: 'active' }).select('name').lean();
  if (!employmentTypes.length || !skill) {
    throw new Error('Need active employmentType and Semi-Skilled skillCategory master data.');
  }

  const locations = await Location.find({ status: 'active' }).sort({ organizationId: 1, name: 1 }).lean();
  if (!locations.length) throw new Error('No active locations found.');

  const members = await extractMembers(PDF_PATH);
  const usedUans = new Set((await Employee.find({ uan: { $ne: '' } }).select('uan').lean()).map((row) => row.uan));
  let memberIndex = 0;
  const nextMember = () => {
    while (memberIndex < members.length) {
      const member = members[memberIndex];
      memberIndex += 1;
      if (!usedUans.has(member.uan)) return member;
    }
    return null;
  };

  let created = 0;
  let alreadyFilled = 0;

  for (const location of locations) {
    const currentCount = await Employee.countDocuments({ locationId: location._id, status: 'active' });
    const missing = Math.max(0, PER_LOCATION - currentCount);
    console.log(`\n${location.name} · ${location.designation} (have ${currentCount}, add ${missing})`);
    if (missing === 0) {
      alreadyFilled += 1;
      continue;
    }

    for (let slot = 0; slot < missing; slot += 1) {
      const member = nextMember();
      if (!member) throw new Error(`Ran out of ECR names while filling ${location.name}.`);
      const employmentType = employmentTypes[created % employmentTypes.length].name;
      const employee = await createEmployee(
        admin,
        employeeInput(String(location.organizationId), location, member, created + 1, employmentType, skill.name),
      );
      usedUans.add(member.uan);
      created += 1;
      console.log(`  + ${employee.name}`);
    }
  }

  await mongoose.disconnect();
  console.log(`\nDone. Created ${created}. Locations already full: ${alreadyFilled}.`);
}

main().catch(async (error) => {
  console.error(error.message || error);
  try { await mongoose.disconnect(); } catch (_) { /* ignore */ }
  process.exit(1);
});
