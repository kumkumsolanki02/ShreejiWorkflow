// Creates 5 organizations with 3 place-name locations each.
// Run: node src/scripts/seed-five-organizations.js --yes
require('dotenv').config({ quiet: true });
const mongoose = require('mongoose');
const User = require('../models/User');
const { createOrganization } = require('../services/organizationService');
const { createLocation } = require('../services/locationService');

const ORG_PASSWORD = 'Shreeji@2026';

const ORGANIZATIONS = [
  {
    organizationName: 'Aravali Landscape Care',
    name: 'Vikram Singh Rathore',
    email: 'aravali.landscape@shreeji.local',
    governmentType: 'State',
    area: 'A - Inside city',
    phone: '+91 141 255 4101',
    address: 'C-Scheme, Jaipur, Rajasthan 302001',
    industry: 'Landscape & horticulture',
    website: 'https://aravali.example',
    posts: [
      { workName: 'Garden Work', designations: ['Mali', 'Gardener'] },
      { workName: 'Park Care', designations: ['Helper', 'Supervisor'] },
    ],
    locations: [
      { workName: 'Garden Work', name: 'Jhalana Garden', designation: 'Mali', address: 'Jhalana Doongri, Jaipur', opNumber: 'ALC-101' },
      { workName: 'Park Care', name: 'Central Park', designation: 'Supervisor', address: 'C-Scheme Circle, Jaipur', opNumber: 'ALC-102' },
      { workName: 'Garden Work', name: 'Amer Nursery', designation: 'Gardener', address: 'Amer Road, Jaipur', opNumber: 'ALC-103' },
    ],
  },
  {
    organizationName: 'Sabarmati Site Services',
    name: 'Nisha Patel',
    email: 'sabarmati.sites@shreeji.local',
    governmentType: 'State',
    area: 'B - Mid city',
    phone: '+91 79 2658 2202',
    address: 'Ashram Road, Ahmedabad, Gujarat 380009',
    industry: 'Site & campus care',
    website: 'https://sabarmati.example',
    posts: [
      { workName: 'Campus Care', designations: ['Worker', 'Helper'] },
      { workName: 'Field Work', designations: ['Worker', 'Mali'] },
    ],
    locations: [
      { workName: 'Campus Care', name: 'Riverfront Promenade', designation: 'Worker', address: 'Sabarmati Riverfront, Ahmedabad', opNumber: 'SSS-201' },
      { workName: 'Field Work', name: 'Science City Grounds', designation: 'Mali', address: 'Science City Road, Ahmedabad', opNumber: 'SSS-202' },
      { workName: 'Campus Care', name: 'Law Garden Campus', designation: 'Helper', address: 'Ellis Bridge, Ahmedabad', opNumber: 'SSS-203' },
    ],
  },
  {
    organizationName: 'Malwa Ground Works',
    name: 'Rajesh Verma',
    email: 'malwa.grounds@shreeji.local',
    governmentType: 'State',
    area: 'C - Out of city',
    phone: '+91 731 243 3303',
    address: 'Vijay Nagar, Indore, Madhya Pradesh 452010',
    industry: 'Ground maintenance',
    website: 'https://malwa.example',
    posts: [
      { workName: 'Field Work', designations: ['Worker', 'Mali'] },
      { workName: 'Park Care', designations: ['Helper', 'Supervisor'] },
    ],
    locations: [
      { workName: 'Park Care', name: 'Nehru Park', designation: 'Helper', address: 'AB Road, Indore', opNumber: 'MGW-301' },
      { workName: 'Field Work', name: 'Ralamandal Depot', designation: 'Worker', address: 'Ralamandal, Indore', opNumber: 'MGW-302' },
      { workName: 'Park Care', name: 'Pipliyapala Lake', designation: 'Supervisor', address: 'Ring Road, Indore', opNumber: 'MGW-303' },
    ],
  },
  {
    organizationName: 'Chambal Field Support',
    name: 'Anita Sharma',
    email: 'chambal.field@shreeji.local',
    governmentType: 'Central',
    area: 'B - Mid city',
    phone: '+91 744 232 4404',
    address: 'Civil Lines, Kota, Rajasthan 324001',
    industry: 'Field & park services',
    website: 'https://chambal.example',
    posts: [
      { workName: 'Garden Work', designations: ['Mali', 'Gardener'] },
      { workName: 'Campus Care', designations: ['Worker', 'Helper'] },
    ],
    locations: [
      { workName: 'Garden Work', name: 'Chambal Garden', designation: 'Gardener', address: 'Chambal Road, Kota', opNumber: 'CFS-401' },
      { workName: 'Campus Care', name: 'Thermal Colony', designation: 'Worker', address: 'KTPS Colony, Kota', opNumber: 'CFS-402' },
      { workName: 'Garden Work', name: 'Kishore Sagar Bund', designation: 'Mali', address: 'Nayapura, Kota', opNumber: 'CFS-403' },
    ],
  },
  {
    organizationName: 'Girnar Campus Care',
    name: 'Mehul Desai',
    email: 'girnar.campus@shreeji.local',
    governmentType: 'State',
    area: 'A - Inside city',
    phone: '+91 285 262 5505',
    address: 'Kalwa Chowk, Junagadh, Gujarat 362001',
    industry: 'Campus & garden care',
    website: 'https://girnar.example',
    posts: [
      { workName: 'Garden Work', designations: ['Mali', 'Gardener'] },
      { workName: 'Park Care', designations: ['Helper', 'Supervisor'] },
      { workName: 'Campus Care', designations: ['Worker', 'Helper'] },
    ],
    locations: [
      { workName: 'Park Care', name: 'Sakkarbaug Zoo Park', designation: 'Supervisor', address: 'Sakkarbaug, Junagadh', opNumber: 'GCC-501' },
      { workName: 'Garden Work', name: 'Girnar Trail Base', designation: 'Mali', address: 'Girnar Taleti, Junagadh', opNumber: 'GCC-502' },
      { workName: 'Campus Care', name: 'University Campus', designation: 'Helper', address: 'Bhakta Kavi Narsinh Mehta University, Junagadh', opNumber: 'GCC-503' },
    ],
  },
];

async function main() {
  if (!process.argv.includes('--yes')) {
    throw new Error('Run with --yes to create the 5 organizations and their locations.');
  }
  if (process.env.NODE_ENV === 'production') throw new Error('Demo data cannot be seeded in production.');
  if (!process.env.MONGODB_URI) throw new Error('Set MONGODB_URI before seeding.');

  await mongoose.connect(process.env.MONGODB_URI);
  const adminDoc = await User.findOne({ role: 'admin', status: 'active' }).lean();
  if (!adminDoc) throw new Error('No active admin account found.');
  const admin = { role: 'admin', id: String(adminDoc._id), name: adminDoc.name, email: adminDoc.email };

  for (const spec of ORGANIZATIONS) {
    const existing = await User.findOne({ email: spec.email.toLowerCase() }).lean();
    if (existing) {
      console.log(`Skip existing org: ${spec.organizationName}`);
      continue;
    }

    const { locations, ...orgInput } = spec;
    const { organization } = await createOrganization({
      ...orgInput,
      password: ORG_PASSWORD,
      status: 'active',
    });
    console.log(`Created org: ${organization.organizationName}`);

    for (const location of locations) {
      const created = await createLocation(admin, organization.id, {
        ...location,
        status: 'active',
      });
      console.log(`  + ${created.name} (${created.workName} · ${created.designation})`);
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
