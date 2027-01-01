const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const bcrypt = require('bcryptjs');
const { createApp } = require('../src/app');
const { requireRole } = require('../src/middleware/auth');
const Attendance = require('../src/models/Attendance');
const Employee = require('../src/models/Employee');
const Location = require('../src/models/Location');
const User = require('../src/models/User');
const {
  assignEmployees,
  createEmployee,
  deleteEmployee,
  listEmployees,
  transferEmployees,
  unassignEmployees,
  updateEmployee,
} = require('../src/services/employeeService');
const {
  bulkMarkAttendance,
  getAttendanceRegister,
  listAttendance,
  listAttendanceHistory,
  markAttendance,
  parseAttendanceMonth,
  parseAttendanceSheet,
} = require('../src/services/attendanceService');
const { detectSheetPeriod, interpretMark, matchExtractedEmployee, parseSheetMatrix, parseSheetMatrixMonth, pdfPagesToMatrix } = require('../src/services/attendanceSheetParser');
const { summarizeAttendance } = require('../src/utils/attendanceStatus');
const { calculateBankPayments, calculatePayroll, calculateWageRegister, wageRegisterRow } = require('../src/services/payrollService');
const { createOrganization, updateOrganization } = require('../src/services/organizationService');
const { createToken, register, verifyToken } = require('../src/services/authService');
const { createLocation, deleteLocation, listLocations, updateLocation, validateLocationInput } = require('../src/services/locationService');
const MasterData = require('../src/models/MasterData');
const { createMasterData, deleteMasterData, updateMasterData } = require('../src/services/masterDataService');
const DocumentSettings = require('../src/models/DocumentSettings');
const { DOCUMENT_FIELDS, getDocumentSettings, getSettingsFor, updateDocumentSettings } = require('../src/services/documentSettingsService');

process.env.JWT_EXPIRES_IN = '8h';

test('health endpoint works without MongoDB', async (t) => {
  process.env.NODE_ENV = 'test';
  const server = createApp().listen(0);
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok', database: 'disconnected' });
});

test('API responses include Helmet security headers', async (t) => {
  process.env.NODE_ENV = 'test';
  const server = createApp().listen(0);
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/health`, {
    headers: { origin: 'http://localhost:5173' },
  });
  assert.equal(response.headers.get('x-powered-by'), null);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(response.headers.get('content-security-policy'), "default-src 'none';frame-ancestors 'none'");
  assert.match(response.headers.get('strict-transport-security'), /max-age=\d+/);
  assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:5173');
});

test('login is rate limited per email and per IP', async (t) => {
  const { resetAuthRateLimits } = require('../src/middleware/rateLimit');
  process.env.NODE_ENV = 'test';
  resetAuthRateLimits();
  const server = createApp().listen(0);
  await once(server, 'listening');
  t.after(() => {
    resetAuthRateLimits();
    return new Promise((resolve) => server.close(resolve));
  });

  const login = (email) => fetch(`http://127.0.0.1:${server.address().port}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'wrong-password' }),
  });

  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await login('Victim@Example.com')).status, 503);
  }
  const blocked = await login('victim@example.com');
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  assert.deepEqual(await blocked.json(), { message: 'Too many sign-in attempts. Please try again later.' });

  assert.equal((await login('other@example.com')).status, 503);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await login(`user${attempt}@example.com`);
  }
  assert.equal((await login('fresh@example.com')).status, 429);
});

test('password reset requests are rate limited', async (t) => {
  const { resetAuthRateLimits } = require('../src/middleware/rateLimit');
  process.env.NODE_ENV = 'test';
  resetAuthRateLimits();
  const server = createApp().listen(0);
  await once(server, 'listening');
  t.after(() => {
    resetAuthRateLimits();
    return new Promise((resolve) => server.close(resolve));
  });

  const base = `http://127.0.0.1:${server.address().port}/api/auth`;
  const post = (path, body) => fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  for (let attempt = 0; attempt < 3; attempt += 1) {
    assert.equal((await post('/forgot-password', { email: 'owner@example.com' })).status, 503);
  }
  assert.equal((await post('/forgot-password', { email: 'owner@example.com' })).status, 429);

  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal((await post('/reset-password', { token: 'x', password: 'StrongPass123' })).status, 503);
  }
  assert.equal((await post('/reset-password', { token: 'x', password: 'StrongPass123' })).status, 429);
});

test('organization creation requires authentication', async (t) => {
  process.env.NODE_ENV = 'test';
  const server = createApp().listen(0);
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/organizations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Owner',
      organizationName: 'Example Org',
      email: 'owner@example.com',
      password: 'StrongPass123',
    }),
  });
  assert.equal(response.status, 401);

  const updateResponse = await fetch(`http://127.0.0.1:${server.address().port}/api/organizations/507f1f77bcf86cd799439011`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Owner',
      organizationName: 'Example Org',
      email: 'owner@example.com',
    }),
  });
  assert.equal(updateResponse.status, 401);
});

test('organization creation saves and returns optional profile details', async () => {
  const originalCreate = User.create;
  User.create = async (input) => ({ id: '507f1f77bcf86cd799439011', ...input, createdAt: new Date() });

  try {
    const result = await createOrganization({
      name: 'Owner',
      organizationName: 'Example Org',
      email: 'owner@example.com',
      password: 'StrongPass123',
      phone: '+1 555 123 4567',
      address: '1 Main Street, Example City',
      about: 'A local technology company.',
      website: 'https://example.com',
      industry: 'Technology',
    });

    assert.equal(result.organization.phone, '+1 555 123 4567');
    assert.equal(result.organization.address, '1 Main Street, Example City');
    assert.equal(result.organization.about, 'A local technology company.');
    assert.equal(result.organization.website, 'https://example.com');
    assert.equal(result.organization.industry, 'Technology');
  } finally {
    User.create = originalCreate;
  }
});

test('organization signup creates an active organization and signs it in', async () => {
  const originalCreate = User.create;
  const originalSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'x'.repeat(32);
  let createdInput;
  User.create = async (input) => {
    createdInput = input;
    return { id: '507f1f77bcf86cd799439011', ...input, createdAt: new Date() };
  };

  try {
    const result = await register({
      role: 'organization',
      name: 'Owner',
      organizationName: 'Example Org',
      email: 'Owner@Example.com',
      password: 'StrongPass123',
      status: 'disabled',
    });

    assert.equal(createdInput.role, 'organization');
    assert.equal(createdInput.status, 'active');
    assert.equal(result.user.email, 'owner@example.com');
    assert.equal(result.user.role, 'organization');
    assert.equal(typeof result.token, 'string');
  } finally {
    User.create = originalCreate;
    process.env.JWT_SECRET = originalSecret;
  }
});

test('admin signup works with name, email and password', async () => {
  const originalCreate = User.create;
  const originalSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'x'.repeat(32);
  User.create = async (input) => ({ id: '507f1f77bcf86cd799439012', ...input, createdAt: new Date() });
  const adminInput = { role: 'admin', name: 'Admin', email: 'admin@example.com', password: 'StrongPass123' };

  try {
    const result = await register(adminInput);
    assert.equal(result.user.role, 'admin');
    assert.equal(typeof result.token, 'string');

    await assert.rejects(register({ ...adminInput, password: 'short' }), { statusCode: 400 });
    await assert.rejects(register({ ...adminInput, email: 'not-an-email' }), { statusCode: 400 });
  } finally {
    User.create = originalCreate;
    process.env.JWT_SECRET = originalSecret;
  }
});

test('login tokens expire after 7 days by default and expired tokens are rejected', () => {
  const originalSecret = process.env.JWT_SECRET;
  const originalExpiry = process.env.JWT_EXPIRES_IN;
  process.env.JWT_SECRET = 'x'.repeat(32);
  const user = { id: '507f1f77bcf86cd799439012', role: 'admin' };

  try {
    delete process.env.JWT_EXPIRES_IN;
    const payload = verifyToken(createToken(user));
    assert.equal(payload.exp - payload.iat, 7 * 24 * 60 * 60);
    assert.equal(payload.sub, user.id);

    process.env.JWT_EXPIRES_IN = '-1s';
    assert.throws(() => verifyToken(createToken(user)), { name: 'TokenExpiredError' });
  } finally {
    process.env.JWT_SECRET = originalSecret;
    if (originalExpiry === undefined) delete process.env.JWT_EXPIRES_IN;
    else process.env.JWT_EXPIRES_IN = originalExpiry;
  }
});

test('signup rejects unknown roles', async () => {
  await assert.rejects(register({ role: 'superuser', name: 'X', email: 'x@example.com', password: 'StrongPass123' }), { statusCode: 400 });
});

test('organization updates preserve optional profile details when omitted', async () => {
  const originalFindOneAndUpdate = User.findOneAndUpdate;
  const originalFindOne = User.findOne;
  User.findOne = () => ({ select: async () => ({ posts: [], governmentType: 'Central', area: 'A - Inside city' }) });
  const currentOrganization = {
    id: '507f1f77bcf86cd799439011',
    name: 'Old Owner',
    organizationName: 'Example Org',
    email: 'owner@example.com',
    role: 'organization',
    status: 'active',
    phone: '+1 555 123 4567',
    address: '1 Main Street',
    about: 'A local technology company.',
    website: 'https://example.com',
    industry: 'Technology',
  };
  User.findOneAndUpdate = async (_filter, update) => ({ ...currentOrganization, ...update.$set });

  try {
    const result = await updateOrganization('507f1f77bcf86cd799439011', {
      name: 'New Owner',
      organizationName: 'Example Org',
      email: 'owner@example.com',
    });

    assert.equal(result.phone, currentOrganization.phone);
    assert.equal(result.address, currentOrganization.address);
    assert.equal(result.about, currentOrganization.about);
    assert.equal(result.website, currentOrganization.website);
    assert.equal(result.industry, currentOrganization.industry);
  } finally {
    User.findOneAndUpdate = originalFindOneAndUpdate;
    User.findOne = originalFindOne;
  }
});

test('organization updates hash a new password and sign out existing sessions', async () => {
  const originalFindOneAndUpdate = User.findOneAndUpdate;
  const originalFindOne = User.findOne;
  User.findOne = () => ({ select: async () => ({ posts: [], governmentType: 'Central', area: 'A - Inside city' }) });
  let capturedUpdate;
  User.findOneAndUpdate = async (_filter, update) => {
    capturedUpdate = update;
    return { id: '507f1f77bcf86cd799439011', role: 'organization', status: 'active', ...update.$set };
  };

  try {
    const input = { name: 'Owner', organizationName: 'Example Org', email: 'owner@example.com' };
    await updateOrganization('507f1f77bcf86cd799439011', { ...input, password: '1234567890' });
    assert.notEqual(capturedUpdate.$set.password, '1234567890');
    assert.equal(await bcrypt.compare('1234567890', capturedUpdate.$set.password), true);
    assert.ok(capturedUpdate.$set.passwordChangedAt instanceof Date);
    assert.deepEqual(Object.keys(capturedUpdate.$unset).sort(), ['passwordResetExpires', 'passwordResetTokenHash']);

    await updateOrganization('507f1f77bcf86cd799439011', { ...input, password: '' });
    assert.equal(capturedUpdate.$set.password, undefined);
    assert.equal(capturedUpdate.$unset, undefined);

    await assert.rejects(updateOrganization('507f1f77bcf86cd799439011', { ...input, password: 'short' }), { statusCode: 400 });
  } finally {
    User.findOneAndUpdate = originalFindOneAndUpdate;
    User.findOne = originalFindOne;
  }
});

test('employee routes require authentication', async (t) => {
  process.env.NODE_ENV = 'test';
  const server = createApp().listen(0);
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/employees`);
  assert.equal(response.status, 401);

  const deleteResponse = await fetch(`http://127.0.0.1:${server.address().port}/api/employees/507f1f77bcf86cd799439011`, {
    method: 'DELETE',
  });
  assert.equal(deleteResponse.status, 401);

  const letterResponse = await fetch(`http://127.0.0.1:${server.address().port}/api/employees/507f1f77bcf86cd799439011/appointment-letter`, {
    method: 'POST',
  });
  assert.equal(letterResponse.status, 401);
});

test('accounts cannot be created without an admin session', async (t) => {
  process.env.NODE_ENV = 'test';
  const server = createApp().listen(0);
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  for (const role of ['admin', 'organization']) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role, name: 'Intruder', organizationName: 'Intruder Org', email: 'intruder@example.com', password: 'StrongPass123' }),
    });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('set-cookie'), null);
  }
});

test('appointment letter email rejects malformed employee ids before database access', async () => {
  const { sendAppointmentLetterEmail } = require('../src/services/appointmentLetterEmailService');
  await assert.rejects(
    sendAppointmentLetterEmail(
      { id: '507f1f77bcf86cd799439011', role: 'admin' },
      { employeeId: 'not-an-id', locationId: '507f1f77bcf86cd799439012', file: { buffer: Buffer.from('pdf') } },
    ),
    (error) => error.statusCode === 400 && error.message === 'Invalid employee id.',
  );
});

test('appointment letter email sends the PDF to the assigned employee', async () => {
  const nodemailer = require('nodemailer');
  const { sendAppointmentLetterEmail } = require('../src/services/appointmentLetterEmailService');
  const originalLocationFindOne = Location.findOne;
  const originalEmployeeFindOne = Employee.findOne;
  const originalCreateTransport = nodemailer.createTransport;
  const originalSmtpEnvironment = Object.fromEntries(
    ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM']
      .map((key) => [key, process.env[key]]),
  );
  const locationId = '507f1f77bcf86cd799439012';
  const organizationId = '507f1f77bcf86cd799439013';
  const employeeId = '507f1f77bcf86cd799439014';
  const pdf = Buffer.from('%PDF-1.4 test');
  let sentMessage;

  process.env.SMTP_HOST = 'smtp.example.com';
  process.env.SMTP_PORT = '587';
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_USER = 'mailer';
  process.env.SMTP_PASS = 'secret';
  process.env.MAIL_FROM = 'Shreeji <mail@example.com>';
  Location.findOne = (filter) => {
    assert.deepEqual(filter, { _id: locationId, organizationId });
    return { select: async () => ({ _id: locationId, organizationId, name: 'Main Site' }) };
  };
  Employee.findOne = (filter) => {
    assert.deepEqual(filter, { _id: employeeId, organizationId, locationId });
    return { select: async () => ({ name: 'Employee Name', email: 'employee@example.com' }) };
  };
  nodemailer.createTransport = (options) => {
    assert.equal(options.host, 'smtp.example.com');
    return {
      sendMail: async (message) => {
        sentMessage = message;
      },
    };
  };

  try {
    const result = await sendAppointmentLetterEmail(
      { id: organizationId, role: 'organization' },
      { employeeId, locationId, file: { buffer: pdf } },
    );

    assert.deepEqual(result, { sent: true });
    assert.equal(sentMessage.to, 'employee@example.com');
    assert.equal(sentMessage.attachments[0].content, pdf);
    assert.equal(sentMessage.attachments[0].contentType, 'application/pdf');
  } finally {
    Location.findOne = originalLocationFindOne;
    Employee.findOne = originalEmployeeFindOne;
    nodemailer.createTransport = originalCreateTransport;
    for (const [key, value] of Object.entries(originalSmtpEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('combined appointment letters are emailed to the owning organization', async () => {
  const nodemailer = require('nodemailer');
  const { sendOrganizationAppointmentLettersEmail } = require('../src/services/appointmentLetterEmailService');
  const originalLocationFindOne = Location.findOne;
  const originalUserFindOne = User.findOne;
  const originalCreateTransport = nodemailer.createTransport;
  const originalSmtpEnvironment = Object.fromEntries(
    ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM']
      .map((key) => [key, process.env[key]]),
  );
  const locationId = '507f1f77bcf86cd799439022';
  const organizationId = '507f1f77bcf86cd799439023';
  const pdf = Buffer.from('%PDF-1.4 combined test');
  let sentMessage;

  process.env.SMTP_HOST = 'smtp.example.com';
  process.env.SMTP_PORT = '587';
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_USER = 'mailer';
  process.env.SMTP_PASS = 'secret';
  process.env.MAIL_FROM = 'Shreeji <mail@example.com>';
  Location.findOne = (filter) => {
    assert.deepEqual(filter, { _id: locationId });
    return { select: async () => ({ _id: locationId, organizationId, name: 'Main Site' }) };
  };
  User.findOne = (filter) => {
    assert.deepEqual(filter, { _id: organizationId, role: 'organization' });
    return { select: async () => ({ email: 'organization@example.com', organizationName: 'Example Organization' }) };
  };
  nodemailer.createTransport = () => ({
    sendMail: async (message) => {
      sentMessage = message;
    },
  });

  try {
    const result = await sendOrganizationAppointmentLettersEmail(
      { id: '507f1f77bcf86cd799439024', role: 'admin' },
      { locationId, file: { buffer: pdf } },
    );

    assert.deepEqual(result, { sent: true });
    assert.equal(sentMessage.to, 'organization@example.com');
    assert.match(sentMessage.subject, /Main Site/);
    assert.equal(sentMessage.attachments.length, 1);
    assert.equal(sentMessage.attachments[0].content, pdf);
    assert.equal(sentMessage.attachments[0].contentType, 'application/pdf');
  } finally {
    Location.findOne = originalLocationFindOne;
    User.findOne = originalUserFindOne;
    nodemailer.createTransport = originalCreateTransport;
    for (const [key, value] of Object.entries(originalSmtpEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('SMTP delivery failures return a safe gateway error and log protocol diagnostics', async () => {
  const nodemailer = require('nodemailer');
  const { sendOrganizationAppointmentLettersEmail } = require('../src/services/appointmentLetterEmailService');
  const originalLocationFindOne = Location.findOne;
  const originalUserFindOne = User.findOne;
  const originalCreateTransport = nodemailer.createTransport;
  const originalConsoleError = console.error;
  const originalSmtpEnvironment = Object.fromEntries(
    ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM']
      .map((key) => [key, process.env[key]]),
  );
  const locationId = '507f1f77bcf86cd799439032';
  const organizationId = '507f1f77bcf86cd799439033';
  let loggedDiagnostics;

  process.env.SMTP_HOST = 'smtp.example.com';
  process.env.SMTP_PORT = '587';
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_USER = 'mailer';
  process.env.SMTP_PASS = 'secret';
  process.env.MAIL_FROM = 'Shreeji <mail@example.com>';
  Location.findOne = () => ({
    select: async () => ({ _id: locationId, organizationId, name: 'Main Site' }),
  });
  User.findOne = () => ({
    select: async () => ({ email: 'organization@example.com', organizationName: 'Example Organization' }),
  });
  nodemailer.createTransport = () => ({
    sendMail: async () => {
      const error = new Error('Sensitive SMTP response text');
      error.code = 'EAUTH';
      error.command = 'AUTH PLAIN';
      error.responseCode = 535;
      throw error;
    },
  });
  console.error = (message, details) => {
    loggedDiagnostics = { message, details };
  };

  try {
    await assert.rejects(
      sendOrganizationAppointmentLettersEmail(
        { id: '507f1f77bcf86cd799439034', role: 'admin' },
        { locationId, file: { buffer: Buffer.from('%PDF-1.4 test') } },
      ),
      (error) => error.statusCode === 502 && error.message.includes('SMTP authentication'),
    );
    assert.deepEqual(loggedDiagnostics.details, {
      code: 'EAUTH',
      command: 'AUTH PLAIN',
      responseCode: 535,
    });
    assert.doesNotMatch(JSON.stringify(loggedDiagnostics), /Sensitive SMTP response text|secret/);
  } finally {
    Location.findOne = originalLocationFindOne;
    User.findOne = originalUserFindOne;
    nodemailer.createTransport = originalCreateTransport;
    console.error = originalConsoleError;
    for (const [key, value] of Object.entries(originalSmtpEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('employee creation validates required fields before database access', async () => {
  await assert.rejects(
    createEmployee({ id: 'admin-id', role: 'admin' }, {}),
    (error) => error.statusCode === 400 && error.message === 'Employee name is required.',
  );
});

test('employee bank details must be supplied as a complete set', async () => {
  await assert.rejects(
    createEmployee(
      { id: 'admin-id', role: 'admin' },
      { name: 'Employee', email: 'employee@example.com', bankName: 'Example Bank' },
    ),
    (error) => error.statusCode === 400 && error.message === 'Complete all bank details or leave them all blank.',
  );
});

test('employee bank account number rejects invalid characters', async () => {
  await assert.rejects(
    createEmployee(
      { id: 'admin-id', role: 'admin' },
      {
        name: 'Employee',
        email: 'employee@example.com',
        bankName: 'Example Bank',
        bankBranch: 'Main',
        bankAccountHolder: 'Employee',
        bankAccountNumber: '12!@',
        bankRoutingCode: 'ABC123',
      },
    ),
    (error) => error.statusCode === 400 && error.message === 'Account number must be 4-34 letters or digits.',
  );
});

test('employee creation rejects negative daily salary before database access', async () => {
  await assert.rejects(
    createEmployee(
      { id: 'admin-id', role: 'admin' },
      { name: 'Employee', email: 'employee@example.com', dailySalary: -10, currency: 'NRI' },
    ),
    (error) => error.statusCode === 400 && error.message === 'Daily salary must be a valid non-negative amount.',
  );
});

test('employee creation validates the currency code before database access', async () => {
  await assert.rejects(
    createEmployee(
      { id: 'admin-id', role: 'admin' },
      { name: 'Employee', email: 'employee@example.com', dailySalary: 100, currency: 'USDX' },
    ),
    (error) => error.statusCode === 400 && error.message === 'Currency must be a three-letter code.',
  );
});

test('employee deletion rejects malformed ids before database access', async () => {
  await assert.rejects(
    deleteEmployee({ id: '507f1f77bcf86cd799439011', role: 'organization' }, 'not-an-id'),
    (error) => error.statusCode === 400 && error.message === 'Invalid employee id.',
  );
});

test('organization users cannot assign employees to another organization', async () => {
  await assert.rejects(
    updateEmployee(
      { id: '507f1f77bcf86cd799439011', role: 'organization' },
      '507f1f77bcf86cd799439012',
      { organizationId: '507f1f77bcf86cd799439013' },
    ),
    (error) => error.statusCode === 403,
  );
});

test('organization users cannot edit employee records', async () => {
  await assert.rejects(
    updateEmployee(
      { id: '507f1f77bcf86cd799439011', role: 'organization' },
      '507f1f77bcf86cd799439012',
      { name: 'Changed Name' },
    ),
    (error) => error.statusCode === 403 && error.message === 'Only administrators can edit employees.',
  );
});

test('employee batch assignment requires at least one employee', async () => {
  await assert.rejects(
    assignEmployees(
      { id: '507f1f77bcf86cd799439011', role: 'admin' },
      { organizationId: '507f1f77bcf86cd799439012', employeeIds: [] },
    ),
    (error) => error.statusCode === 400 && error.message === 'Select between 1 and 100 valid employees.',
  );
});

test('moving employees to another location only allows a matching designation', async () => {
  const originals = {
    userFindOne: User.findOne,
    locationFindOne: Location.findOne,
    locationFindById: Location.findById,
    employeeFind: Employee.find,
    employeeFindOne: Employee.findOne,
    employeeUpdateMany: Employee.updateMany,
    userFind: User.find,
    masterDataFind: MasterData.find,
  };
  const targetOrganizationId = '507f1f77bcf86cd799439021';
  const targetLocationId = '507f1f77bcf86cd799439022';
  const employeeId = '507f1f77bcf86cd799439023';
  let designation = 'Mali';
  let update;

  User.findOne = async () => ({ id: targetOrganizationId, organizationName: 'Target Org', governmentType: 'Central', area: 'A - Inside city' });
  User.find = () => ({ select: () => ({ lean: async () => [] }) });
  MasterData.find = () => ({ select: () => ({ lean: async () => [] }) });
  Location.findOne = async () => ({ id: targetLocationId });
  Location.findById = () => ({ select: async () => ({ designation: 'mali', status: 'active' }) });
  Employee.find = (filter) => {
    const rows = [{
      _id: employeeId,
      name: 'Pawan Joshi',
      email: 'pawan@example.com',
      designation,
      organizationId: '507f1f77bcf86cd799439011',
      locationId: '507f1f77bcf86cd799439012',
      status: 'active',
    }];
    assert.deepEqual(filter, { _id: { $in: [employeeId] } });
    const result = Promise.resolve(rows);
    result.populate = async () => rows.map((row) => ({ ...row, organizationId: targetOrganizationId, locationId: targetLocationId }));
    return result;
  };
  Employee.findOne = () => ({ select: async () => null });
  Employee.updateMany = async (filter, change) => {
    update = { filter, change };
    return { modifiedCount: 1 };
  };

  try {
    const admin = { id: '507f1f77bcf86cd799439099', role: 'admin' };
    const input = { organizationId: targetOrganizationId, locationId: targetLocationId, employeeIds: [employeeId] };
    const [moved] = await transferEmployees(admin, input);
    assert.equal(moved.organizationId, targetOrganizationId);
    assert.equal(moved.locationId, targetLocationId);
    assert.deepEqual(update.filter, { _id: { $in: [employeeId] } });
    assert.equal(update.change.$set.organizationId, targetOrganizationId);
    assert.equal(update.change.$set.locationId, targetLocationId);
    assert.ok(update.change.$set.locationAssignedAt instanceof Date);

    designation = 'Security Guard';
    update = undefined;
    await assert.rejects(
      transferEmployees(admin, input),
      (error) => error.statusCode === 400 && /designation mali/.test(error.message),
    );
    assert.equal(update, undefined);

    await assert.rejects(
      transferEmployees({ id: targetOrganizationId, role: 'organization' }, input),
      (error) => error.statusCode === 403,
    );
  } finally {
    User.findOne = originals.userFindOne;
    Location.findOne = originals.locationFindOne;
    Location.findById = originals.locationFindById;
    Employee.find = originals.employeeFind;
    Employee.findOne = originals.employeeFindOne;
    Employee.updateMany = originals.employeeUpdateMany;
    User.find = originals.userFind;
    MasterData.find = originals.masterDataFind;
  }
});

test('removing an employee from an organization keeps the employee and attendance records', async () => {
  const originalFind = Employee.find;
  const originalUpdateMany = Employee.updateMany;
  const originalDeleteMany = Attendance.deleteMany;
  const employeeId = '507f1f77bcf86cd799439012';
  const organizationId = '507f1f77bcf86cd799439011';
  let employeeUpdate;

  Employee.find = async (filter) => {
    assert.deepEqual(filter, { _id: { $in: [employeeId] }, organizationId });
    return [{ toObject: () => ({
      _id: employeeId,
      organizationId,
      name: 'Employee Name',
      email: 'employee@example.com',
      status: 'active',
    }) }];
  };
  Employee.updateMany = async (filter, update) => {
    employeeUpdate = { filter, update };
    return { modifiedCount: 1 };
  };
  Attendance.deleteMany = async () => {
    assert.fail('Unassigning an employee must retain attendance records.');
  };

  try {
    const result = await unassignEmployees(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      { organizationId, employeeIds: [employeeId] },
    );

    assert.deepEqual(employeeUpdate, {
      filter: { _id: { $in: [employeeId] }, organizationId },
      update: { $set: { organizationId: null, locationId: null, locationAssignedAt: null } },
    });
    assert.equal(result[0].id, employeeId);
    assert.equal(result[0].organizationId, '');
  } finally {
    Employee.find = originalFind;
    Employee.updateMany = originalUpdateMany;
    Attendance.deleteMany = originalDeleteMany;
  }
});

test('organization users can only release employees from their own organization', async () => {
  const originalFind = Employee.find;
  const originalUpdateMany = Employee.updateMany;
  const employeeId = '507f1f77bcf86cd799439012';
  const organizationId = '507f1f77bcf86cd799439011';
  let employeeUpdate;

  Employee.find = async (filter) => {
    assert.deepEqual(filter, { _id: { $in: [employeeId] }, organizationId });
    return [{ toObject: () => ({
      _id: employeeId,
      organizationId,
      name: 'Employee Name',
      email: 'employee@example.com',
      status: 'active',
    }) }];
  };
  Employee.updateMany = async (filter, update) => {
    employeeUpdate = { filter, update };
    return { modifiedCount: 1 };
  };

  try {
    await unassignEmployees(
      { id: organizationId, role: 'organization' },
      { organizationId: '507f1f77bcf86cd799439099', employeeIds: [employeeId] },
    );
    assert.deepEqual(employeeUpdate, {
      filter: { _id: { $in: [employeeId] }, organizationId },
      update: { $set: { organizationId: null, locationId: null, locationAssignedAt: null } },
    });
  } finally {
    Employee.find = originalFind;
    Employee.updateMany = originalUpdateMany;
  }
});

test('attendance routes require authentication', async (t) => {
  process.env.NODE_ENV = 'test';
  const server = createApp().listen(0);
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/attendance`);
  assert.equal(response.status, 401);

  const parseResponse = await fetch(`http://127.0.0.1:${server.address().port}/api/attendance/parse`, { method: 'POST' });
  assert.equal(parseResponse.status, 401);
});

test('attendance marks reject invalid status before database access', async () => {
  await assert.rejects(
    markAttendance(
      { id: '507f1f77bcf86cd799439011', role: 'organization' },
      { employeeId: '507f1f77bcf86cd799439012', date: new Date().toISOString().slice(0, 10), status: 'unknown' },
    ),
    (error) => error.statusCode === 400 && error.message === 'Select a valid attendance status.',
  );
});

test('organization users cannot mark attendance for a previous day', async () => {
  const timezone = 'Pacific/Kiritimati';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(Date.now() - 86_400_000));
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const yesterday = `${values.year}-${values.month}-${values.day}`;
  await assert.rejects(
    markAttendance(
      { id: '507f1f77bcf86cd799439011', role: 'organization' },
      { employeeId: '507f1f77bcf86cd799439012', date: yesterday, status: 'present', timeZone: timezone },
    ),
    (error) => error.statusCode === 400 && error.message === 'Organizations can only mark attendance for today.',
  );
});

test('organization users can mark attendance using their local calendar date', async () => {
  const originalFindEmployee = Employee.findOne;
  const originalFindAttendance = Attendance.findOneAndUpdate;
  const timezone = 'Pacific/Kiritimati';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const today = `${values.year}-${values.month}-${values.day}`;
  const organizationId = '507f1f77bcf86cd799439011';
  const employeeId = '507f1f77bcf86cd799439012';

  Employee.findOne = async () => ({ _id: employeeId });
  Attendance.findOneAndUpdate = async (filter, update) => ({
    employeeId,
    date: today,
    status: update.$set.status,
    updatedAt: new Date(),
  });

  try {
    const result = await markAttendance(
      { id: organizationId, role: 'organization' },
      { employeeId, date: today, status: 'present', timeZone: timezone },
    );
    assert.equal(result.date, today);
    assert.equal(result.status, 'present');
  } finally {
    Employee.findOne = originalFindEmployee;
    Attendance.findOneAndUpdate = originalFindAttendance;
  }
});

test('payroll pays present days only and treats legacy statuses as absent', async () => {
  const originalAttendanceFind = Attendance.find;
  const originalEmployeeFind = Employee.find;
  const employeeId = '507f1f77bcf86cd799439012';
  Attendance.find = () => ({
    lean: async () => [
      { employeeId, status: 'present' },
      { employeeId, status: 'present' },
      { employeeId, status: 'absent' },
      { employeeId, status: 'late' },
      { employeeId, status: 'leave' },
    ],
  });
  Employee.find = () => ({
    lean: async () => [{
      _id: employeeId,
      name: 'Employee',
      email: 'employee@example.com',
      dailySalary: 30,
      currency: 'USD',
    }],
  });

  try {
    const payroll = await calculatePayroll(
      { id: '507f1f77bcf86cd799439011', role: 'organization' },
      { fromDate: '2026-10-01', toDate: '2026-10-31' },
    );

    assert.deepEqual(payroll.paidStatuses, ['present', 'half_day', 'paid_leave']);
    assert.equal(payroll.lines[0].presentDays, 2);
    assert.equal(payroll.lines[0].absentDays, 2);
    assert.equal(payroll.lines[0].otherLeaveDays, 1);
    assert.equal(payroll.lines[0].paidDays, 2);
    assert.equal(payroll.lines[0].grossPay, 60);
    assert.equal('lateDays' in payroll.lines[0], false);
    assert.equal('leaveDays' in payroll.lines[0], false);
  } finally {
    Attendance.find = originalAttendanceFind;
    Employee.find = originalEmployeeFind;
  }
});

test('payroll can be limited to employees with attendance in the date range', async () => {
  const originalAttendanceFind = Attendance.find;
  const originalEmployeeFind = Employee.find;
  const ids = ['507f1f77bcf86cd799439031', '507f1f77bcf86cd799439032'];
  Attendance.find = () => ({ lean: async () => [{ employeeId: ids[0], status: 'present' }] });
  Employee.find = () => ({
    lean: async () => ids.map((id, index) => ({ _id: id, name: `Employee ${index}`, email: `a${index}@example.com`, dailySalary: 100 })),
  });

  try {
    const organization = { id: '507f1f77bcf86cd799439011', role: 'organization' };
    const options = { fromDate: '2026-10-01', toDate: '2026-10-31' };
    assert.equal((await calculatePayroll(organization, options)).lines.length, 2);
    const ranged = await calculatePayroll(organization, { ...options, attendanceOnly: true });
    assert.deepEqual(ranged.lines.map((line) => line.employeeId), [ids[0]]);
    assert.equal(ranged.summary.employees, 1);
  } finally {
    Attendance.find = originalAttendanceFind;
    Employee.find = originalEmployeeFind;
  }
});

test('payroll filters selected employees and paginates on the server with whole-run totals', async () => {
  const originalAttendanceFind = Attendance.find;
  const originalEmployeeFind = Employee.find;
  const ids = ['507f1f77bcf86cd799439021', '507f1f77bcf86cd799439022', '507f1f77bcf86cd799439023'];
  Attendance.find = () => ({
    lean: async () => ids.map((employeeId) => ({ employeeId, status: 'present' })),
  });
  Employee.find = () => ({
    lean: async () => ids.map((id, index) => ({
      _id: id,
      name: `Employee ${String.fromCharCode(65 + index)}`,
      email: `e${index}@example.com`,
      dailySalary: 100,
      currency: 'INR',
    })),
  });

  try {
    const organization = { id: '507f1f77bcf86cd799439011', role: 'organization' };
    const options = { fromDate: '2026-10-01', toDate: '2026-10-31' };
    const selected = await calculatePayroll(organization, { ...options, employeeIds: `${ids[0]},${ids[2]}`, page: '2', limit: '1' });
    assert.deepEqual(selected.lines.map((line) => line.employeeId), [ids[2]]);
    assert.deepEqual(selected.pagination, { page: 2, limit: 1, total: 2, totalPages: 2 });
    assert.deepEqual(selected.summary, { employees: 2, presentDays: 2, absentDays: 0, paidDays: 2 });
    assert.deepEqual(selected.totals, [{ currency: 'INR', total: 200 }]);

    const everything = await calculatePayroll(organization, options);
    assert.equal(everything.lines.length, 3);
    assert.equal(everything.pagination, undefined);

    await assert.rejects(
      calculatePayroll(organization, { ...options, employeeIds: 'bad-id' }),
      (error) => error.statusCode === 400 && error.message === 'Invalid employee id.',
    );
  } finally {
    Attendance.find = originalAttendanceFind;
    Employee.find = originalEmployeeFind;
  }
});

test('attendance history remains visible for inactive employees with an existing record', async () => {
  const originalFindEmployees = Employee.find;
  const originalFindAttendance = Attendance.find;
  const organizationId = '507f1f77bcf86cd799439011';
  const activeEmployeeId = '507f1f77bcf86cd799439012';
  const inactiveWithHistoryId = '507f1f77bcf86cd799439013';
  const inactiveWithoutHistoryId = '507f1f77bcf86cd799439014';
  const employees = [
    { _id: activeEmployeeId, name: 'Active Employee', status: 'active' },
    { _id: inactiveWithHistoryId, name: 'Former Employee', status: 'disabled' },
    { _id: inactiveWithoutHistoryId, name: 'Blocked Employee', status: 'disabled' },
  ];

  Employee.find = (filter) => {
    assert.deepEqual(filter, { organizationId });
    return { sort: () => ({ lean: async () => employees }) };
  };
  Attendance.find = (filter) => {
    assert.deepEqual(filter, { organizationId, date: '2026-10-17' });
    return {
      lean: async () => [{
        employeeId: inactiveWithHistoryId,
        status: 'present',
        date: '2026-10-17',
      }],
    };
  };

  try {
    const result = await listAttendance(
      { id: organizationId, role: 'organization' },
      { date: '2026-10-17' },
    );

    assert.deepEqual(result.attendance.map(({ employeeId, status }) => ({ employeeId, status })), [
      { employeeId: activeEmployeeId, status: null },
      { employeeId: inactiveWithHistoryId, status: 'present' },
    ]);
    assert.equal(result.attendance[1].employeeStatus, 'disabled');
  } finally {
    Employee.find = originalFindEmployees;
    Attendance.find = originalFindAttendance;
  }
});

test('attendance history rejects malformed date filters before database access', async () => {
  await assert.rejects(
    listAttendanceHistory(
      { id: '507f1f77bcf86cd799439011', role: 'organization' },
      { fromDate: 'not-a-date' },
    ),
    (error) => error.statusCode === 400 && error.message === 'Enter a valid attendance date range.',
  );
});

test('absent history includes legacy records such as late', async () => {
  const originalCountDocuments = Attendance.countDocuments;
  const originalFindAttendance = Attendance.find;
  const organizationId = '507f1f77bcf86cd799439011';
  const otherStatuses = ['present', 'half_day', 'leave', 'paid_leave', 'casual_leave', 'sick_leave', 'weekly_off', 'holiday'];
  Attendance.countDocuments = async (filter) => {
    assert.deepEqual(filter, {
      organizationId,
      status: { $nin: otherStatuses },
    });
    return 1;
  };
  Attendance.find = (filter) => {
    assert.deepEqual(filter, {
      organizationId,
      status: { $nin: otherStatuses },
    });
    return {
      populate: () => ({
        sort: () => ({
          skip: () => ({
            limit: () => ({
              lean: async () => [{
                _id: '507f1f77bcf86cd799439015',
                employeeId: { _id: '507f1f77bcf86cd799439012', name: 'Employee' },
                date: '2026-10-01',
                status: 'late',
                updatedAt: new Date('2026-10-01T12:00:00.000Z'),
              }],
            }),
          }),
        }),
      }),
    };
  };

  try {
    const result = await listAttendanceHistory(
      { id: organizationId, role: 'organization' },
      { status: 'absent' },
    );
    assert.equal(result.records[0].status, 'absent');
    assert.equal(result.pagination.total, 1);
  } finally {
    Attendance.countDocuments = originalCountDocuments;
    Attendance.find = originalFindAttendance;
  }
});

test('payroll pays present days only and counts legacy statuses as absent by currency', async () => {
  const originalFindEmployees = Employee.find;
  const originalFindAttendance = Attendance.find;
  const organizationId = '507f1f77bcf86cd799439011';
  const employees = [
    { _id: '507f1f77bcf86cd799439012', name: 'Alex', email: 'alex@example.com', dailySalary: 100, currency: 'INR', bankAccountNumber: '12345678901234' },
    { _id: '507f1f77bcf86cd799439013', name: 'Jamie', email: 'jamie@example.com', dailySalary: 50, currency: 'USD' },
  ];
  const attendance = [
    { employeeId: employees[0]._id, status: 'present', date: '2026-10-01' },
    { employeeId: employees[0]._id, status: 'late', date: '2026-10-02' },
    { employeeId: employees[0]._id, status: 'absent', date: '2026-10-03' },
    { employeeId: employees[0]._id, status: 'leave', date: '2026-10-04' },
    { employeeId: employees[1]._id, status: 'present', date: '2026-10-01' },
  ];

  Attendance.find = (filter) => {
    assert.deepEqual(filter, {
      organizationId,
      date: { $gte: '2026-10-01', $lte: '2026-10-31' },
    });
    return { lean: async () => attendance };
  };
  Employee.find = (filter) => {
    assert.deepEqual(filter, {
      $or: [
        { organizationId },
        { _id: { $in: employees.map(({ _id }) => _id) } },
      ],
    });
    return { lean: async () => employees };
  };

  try {
    const result = await calculatePayroll(
      { id: organizationId, role: 'organization' },
      { fromDate: '2026-10-01', toDate: '2026-10-31' },
    );

    assert.deepEqual(result.lines.map(({ employeeName, paidDays, grossPay }) => ({ employeeName, paidDays, grossPay })), [
      { employeeName: 'Alex', paidDays: 1, grossPay: 100 },
      { employeeName: 'Jamie', paidDays: 1, grossPay: 50 },
    ]);
    assert.equal(result.lines[0].bankAccountNumber, '**** 1234');
    assert.deepEqual(result.totals, [
      { currency: 'INR', total: 100 },
      { currency: 'USD', total: 50 },
    ]);
  } finally {
    Employee.find = originalFindEmployees;
    Attendance.find = originalFindAttendance;
  }
});

test('admin payroll includes employees and attendance from all organizations without a selected organization', async () => {
  const originalFindEmployees = Employee.find;
  const originalFindAttendance = Attendance.find;
  const originalFindUsers = User.find;
  const organizationIds = ['507f1f77bcf86cd799439011', '507f1f77bcf86cd799439014'];
  const employees = [
    { _id: '507f1f77bcf86cd799439012', organizationId: organizationIds[0], name: 'Alex', email: 'alex@example.com', dailySalary: 100, currency: 'USD', bankName: 'North Bank', bankBranch: 'Central', bankAccountHolder: 'Alex', bankAccountNumber: '12345678901234', bankRoutingCode: 'NORTH001' },
    { _id: '507f1f77bcf86cd799439013', organizationId: organizationIds[1], name: 'Jamie', email: 'jamie@example.com', dailySalary: 80, currency: 'USD' },
  ];
  const attendance = [
    { employeeId: employees[0]._id, organizationId: organizationIds[0], status: 'present' },
    { employeeId: employees[1]._id, organizationId: organizationIds[1], status: 'present' },
    { employeeId: employees[1]._id, organizationId: organizationIds[1], status: 'absent' },
  ];

  Attendance.find = (filter) => {
    assert.deepEqual(filter, { date: { $gte: '2026-10-01', $lte: '2026-10-31' } });
    return { lean: async () => attendance };
  };
  Employee.find = (filter) => {
    assert.deepEqual(filter, {
      $or: [
        { organizationId: { $ne: null } },
        { _id: { $in: employees.map(({ _id }) => _id) } },
      ],
    });
    return { lean: async () => employees };
  };
  User.find = (filter) => {
    assert.deepEqual(filter, { role: 'organization' });
    return {
      select: (fields) => {
        assert.equal(fields, '_id organizationName phone address website');
        return {
          lean: async () => [
            { _id: organizationIds[0], organizationName: 'North Office', address: '1 North Road', phone: '+1 555 111 2222', website: 'https://north.example' },
            { _id: organizationIds[1], organizationName: 'South Office', address: '2 South Road', phone: '+1 555 333 4444', website: 'https://south.example' },
          ],
        };
      },
    };
  };

  try {
    const result = await calculatePayroll(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      { fromDate: '2026-10-01', toDate: '2026-10-31' },
    );

    assert.deepEqual(result.lines.map(({ employeeName, organizationName, organizationAddress, organizationPhone, organizationWebsite, bankName, bankBranch, bankAccountHolder, bankAccountNumber, bankRoutingCode, paidDays, grossPay }) => ({
      employeeName,
      organizationName,
      organizationAddress,
      organizationPhone,
      organizationWebsite,
      bankName,
      bankBranch,
      bankAccountHolder,
      bankAccountNumber,
      bankRoutingCode,
      paidDays,
      grossPay,
    })), [
      { employeeName: 'Alex', organizationName: 'North Office', organizationAddress: '1 North Road', organizationPhone: '+1 555 111 2222', organizationWebsite: 'https://north.example', bankName: 'North Bank', bankBranch: 'Central', bankAccountHolder: 'Alex', bankAccountNumber: '12345678901234', bankRoutingCode: 'NORTH001', paidDays: 1, grossPay: 100 },
      { employeeName: 'Jamie', organizationName: 'South Office', organizationAddress: '2 South Road', organizationPhone: '+1 555 333 4444', organizationWebsite: 'https://south.example', bankName: '', bankBranch: '', bankAccountHolder: '', bankAccountNumber: '', bankRoutingCode: '', paidDays: 1, grossPay: 80 },
    ]);
    assert.deepEqual(result.totals, [{ currency: 'USD', total: 180 }]);
  } finally {
    Employee.find = originalFindEmployees;
    Attendance.find = originalFindAttendance;
    User.find = originalFindUsers;
  }
});

test('attendance marking updates the employee/date record and returns the saved status', async () => {
  const originalFindEmployee = Employee.findOne;
  const originalFindAttendance = Attendance.findOneAndUpdate;
  const employeeId = '507f1f77bcf86cd799439012';
  const organizationId = '507f1f77bcf86cd799439011';
  const userId = organizationId;
  const today = new Date().toISOString().slice(0, 10);
  let updateFilter;
  let updateFields;
  let updateCalls = 0;

  Employee.findOne = async (filter) => {
    assert.deepEqual(filter, { _id: employeeId, organizationId, status: 'active' });
    return { _id: employeeId };
  };
  Attendance.findOneAndUpdate = async (filter, update) => {
    updateCalls += 1;
    if (updateCalls === 1) {
      const error = new Error('Duplicate attendance insert race.');
      error.code = 11000;
      throw error;
    }
    updateFilter = filter;
    updateFields = update.$set;
    return {
      employeeId,
      date: today,
      status: update.$set.status,
      updatedAt: new Date('2026-10-17T12:00:00.000Z'),
    };
  };

  try {
    const result = await markAttendance(
      { id: userId, role: 'organization' },
      { employeeId, date: today, status: 'present' },
    );

    assert.deepEqual(updateFilter, { employeeId, date: today });
    assert.deepEqual(updateFields, { organizationId, status: 'present', markedBy: userId, source: 'manual', sourceMark: '', uploadId: null });
    assert.equal(result.status, 'present');
    assert.equal(updateCalls, 2);
  } finally {
    Employee.findOne = originalFindEmployee;
    Attendance.findOneAndUpdate = originalFindAttendance;
  }
});

test('admins can correct attendance before a blocked employee was blocked, but not from the block date', async () => {
  const originalOrganizationFind = User.findOne;
  const originalEmployeeFind = Employee.findOne;
  const originalAttendanceUpdate = Attendance.findOneAndUpdate;
  const organizationId = '507f1f77bcf86cd799439011';
  const employeeId = '507f1f77bcf86cd799439012';
  const adminId = '507f1f77bcf86cd799439013';
  const admin = { id: adminId, role: 'admin' };
  let employeeFilter;
  let employee = { _id: employeeId, name: 'Ramesh', status: 'disabled', disabledOn: '2026-10-15' };
  let saved = 0;

  User.findOne = async () => ({ id: organizationId });
  Employee.findOne = async (filter) => {
    employeeFilter = filter;
    return employee;
  };
  Attendance.findOneAndUpdate = async (filter, update) => {
    saved += 1;
    return { employeeId, date: filter.date, status: update.$set.status, updatedAt: new Date() };
  };

  try {
    const result = await markAttendance(admin, { organizationId, employeeId, date: '2026-10-14', status: 'absent' });
    assert.deepEqual(employeeFilter, { _id: employeeId, organizationId });
    assert.equal(result.status, 'absent');

    for (const date of ['2026-10-15', '2026-10-20']) {
      await assert.rejects(
        markAttendance(admin, { organizationId, employeeId, date, status: 'present' }),
        (error) => error.statusCode === 400 && /blocked on 2026-10-15/.test(error.message),
      );
    }

    employee = { _id: employeeId, name: 'Ramesh', status: 'disabled' };
    await assert.rejects(
      markAttendance(admin, { organizationId, employeeId, date: '2026-01-01', status: 'present' }),
      (error) => error.statusCode === 400 && /is blocked/.test(error.message),
    );
    assert.equal(saved, 1);
  } finally {
    User.findOne = originalOrganizationFind;
    Employee.findOne = originalEmployeeFind;
    Attendance.findOneAndUpdate = originalAttendanceUpdate;
  }
});

test('requireRole rejects an organization from admin-only routes', () => {
  let forwardedError;
  let continued = false;

  requireRole('admin')(
    { user: { role: 'organization' } },
    {},
    (error) => { forwardedError = error; },
  );

  assert.equal(forwardedError.statusCode, 403);
  assert.equal(continued, false);
});

test('location routes require authentication', async (t) => {
  process.env.NODE_ENV = 'test';
  const server = createApp().listen(0);
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const url = `http://127.0.0.1:${server.address().port}/api/organizations/507f1f77bcf86cd799439011/locations`;
  const listResponse = await fetch(url);
  const createResponse = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Main office' }),
  });
  const updateResponse = await fetch(`${url}/507f1f77bcf86cd799439012`, { method: 'PATCH' });
  const deleteResponse = await fetch(`${url}/507f1f77bcf86cd799439012`, { method: 'DELETE' });
  assert.equal(listResponse.status, 401);
  assert.equal(createResponse.status, 401);
  assert.equal(updateResponse.status, 401);
  assert.equal(deleteResponse.status, 401);
});

test('location input requires a work name, location, designation, and valid status', () => {
  assert.throws(
    () => validateLocationInput({ workName: 'Kitchen', name: '  ', designation: 'cook' }),
    (error) => error.statusCode === 400 && error.message === 'Location is required.',
  );
  assert.throws(
    () => validateLocationInput({ workName: 'Kitchen', name: 'Main office', designation: 'cook', status: 'pending' }),
    (error) => error.statusCode === 400 && error.message === 'Status must be active or disabled.',
  );
  assert.throws(
    () => validateLocationInput({ workName: 'Kitchen', name: 'Main office', designation: '  ' }),
    (error) => error.statusCode === 400 && error.message === 'Select a valid designation.',
  );
});

test('location creation rejects a designation missing from master data', async () => {
  const originalUserFindOne = User.findOne;
  const originalMasterFindOne = MasterData.findOne;
  User.findOne = async () => ({ id: '507f1f77bcf86cd799439011' });
  let stored = null;
  MasterData.findOne = (filter) => {
    assert.deepEqual(filter, { type: 'designation', code: 'electrician' });
    return { lean: async () => stored };
  };

  try {
    const create = () => createLocation(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      '507f1f77bcf86cd799439011',
      { workName: 'Kitchen', name: 'Main office', designation: 'Electrician' },
    );
    await assert.rejects(
      create(),
      (error) => error.statusCode === 400 && error.message === 'Select a valid designation from Settings → Master data.',
    );
    stored = { type: 'designation', name: 'Electrician', code: 'electrician', status: 'disabled' };
    await assert.rejects(
      create(),
      (error) => error.statusCode === 400 && error.message === 'The designation "Electrician" is disabled in Settings → Master data.',
    );
  } finally {
    User.findOne = originalUserFindOne;
    MasterData.findOne = originalMasterFindOne;
  }
});

test('master data can only be changed by administrators', async () => {
  const organization = { id: '507f1f77bcf86cd799439011', role: 'organization' };
  await assert.rejects(
    createMasterData(organization, { type: 'designation', name: 'Driver' }),
    (error) => error.statusCode === 403,
  );
  await assert.rejects(
    updateMasterData(organization, '507f1f77bcf86cd799439012', { name: 'Driver' }),
    (error) => error.statusCode === 403,
  );
  await assert.rejects(
    deleteMasterData(organization, '507f1f77bcf86cd799439012'),
    (error) => error.statusCode === 403,
  );
});

test('master data creation validates type and name and derives the stored code', async () => {
  const admin = { id: '507f1f77bcf86cd799439099', role: 'admin' };
  const originalExists = MasterData.exists;
  const originalCreate = MasterData.create;
  let created;
  MasterData.exists = async () => null;
  MasterData.create = async (input) => {
    created = input;
    return { ...input, _id: '507f1f77bcf86cd799439013' };
  };

  try {
    await assert.rejects(
      createMasterData(admin, { type: 'department', name: 'Driver' }),
      (error) => error.statusCode === 400 && error.message === 'Select a valid master data type.',
    );
    await assert.rejects(
      createMasterData(admin, { type: 'designation', name: '   ' }),
      (error) => error.statusCode === 400 && error.message === 'Name is required.',
    );
    await createMasterData(admin, { type: 'employmentType', name: '  Daily   Wage ' });
    assert.deepEqual(created, { type: 'employmentType', name: 'Daily Wage', code: 'daily-wage', status: 'active' });
    const item = await createMasterData(admin, { type: 'designation', name: 'Head Cook' });
    assert.deepEqual(created, { type: 'designation', name: 'Head Cook', code: 'head cook', status: 'active' });
    assert.equal(item.usageCount, 0);
  } finally {
    MasterData.exists = originalExists;
    MasterData.create = originalCreate;
  }
});

test('master data in use cannot be deleted', async () => {
  const originalFindById = MasterData.findById;
  const originalCount = Employee.countDocuments;
  MasterData.findById = async () => ({ _id: '507f1f77bcf86cd799439013', type: 'skillCategory', name: 'Skilled', code: 'skilled' });
  Employee.countDocuments = async () => 3;

  try {
    await assert.rejects(
      deleteMasterData({ id: '507f1f77bcf86cd799439099', role: 'admin' }, '507f1f77bcf86cd799439013'),
      (error) => error.statusCode === 409 && error.message.includes('used by 3 records'),
    );
  } finally {
    MasterData.findById = originalFindById;
    Employee.countDocuments = originalCount;
  }
});

test('document settings fall back to separate defaults until saved', async () => {
  const originalFindOne = DocumentSettings.findOne;
  const keys = [];
  DocumentSettings.findOne = (filter) => {
    keys.push(filter.key);
    return { lean: async () => null };
  };

  try {
    const slip = await getDocumentSettings('salary-slip');
    const letter = await getDocumentSettings('appointment-letter');
    assert.deepEqual(keys, ['salarySlip', 'appointmentLetter']);
    assert.equal(slip.companyName, DOCUMENT_FIELDS.salarySlip.companyName.default);
    assert.equal(slip.signatoryLabel, '*Employer/Pay-in-charge signature');
    assert.equal(slip.phone, '+91-2952-297415');
    assert.equal(slip.annexure, 'Annexure-III');
    assert.equal(letter.companyName, DOCUMENT_FIELDS.appointmentLetter.companyName.default);
    assert.equal(letter.email, 'shreejicaretaker2007@gmail.com');
    assert.equal(letter.terms.split('\n').length, 3);
    await assert.rejects(getDocumentSettings('unknown-document'), (error) => error.statusCode === 404);
  } finally {
    DocumentSettings.findOne = originalFindOne;
  }
});

test('document settings can only be updated by administrators and are validated per document', async () => {
  const originalUpdate = DocumentSettings.findOneAndUpdate;
  const originalFindOne = DocumentSettings.findOne;
  const originalCloudName = process.env.CLOUDINARY_CLOUD_NAME;
  let filter;
  let update;
  DocumentSettings.findOneAndUpdate = (query, change) => {
    filter = query;
    update = change;
    return { lean: async () => ({ key: query.key, values: change.$set.values, updatedAt: new Date('2026-10-22T00:00:00Z') }) };
  };
  DocumentSettings.findOne = () => ({ lean: async () => null });

  try {
    await assert.rejects(
      updateDocumentSettings({ id: '507f1f77bcf86cd799439011', role: 'organization' }, 'salary-slip', { companyName: 'Other Co' }),
      (error) => error.statusCode === 403,
    );
    await assert.rejects(
      updateDocumentSettings({ id: '507f1f77bcf86cd799439099', role: 'admin' }, 'salary-slip', { companyName: '  ', title: 'Salary Slip' }),
      (error) => error.statusCode === 400 && error.message === 'Company name is required.',
    );
    await assert.rejects(
      updateDocumentSettings({ id: '507f1f77bcf86cd799439099', role: 'admin' }, 'appointment-letter', {
        companyName: 'Shreeji', title: 'Letter', shortName: 'Shreeji', email: 'not-an-email',
      }),
      (error) => error.statusCode === 400 && error.message === 'Enter a valid company email.',
    );

    const slip = await updateDocumentSettings(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      'salary-slip',
      { companyName: '  Shreeji Services  ', address: ' Kankroli ', phone: '123', title: 'Pay Slip', signatoryLabel: 'Manager:' },
    );
    assert.deepEqual(filter, { key: 'salarySlip' });
    assert.deepEqual(update, { $set: { values: { annexure: '', statutoryHeading: '', formNumber: '', ruleReference: '', title: 'Pay Slip', companyName: 'Shreeji Services', address: 'Kankroli', phone: '123', washingAllowanceRate: '', signatoryLabel: 'Manager:', signatureImage: '' } } });
    assert.equal(slip.title, 'Pay Slip');

    const letter = await updateDocumentSettings(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      'appointment-letter',
      { companyName: 'Shreeji', title: 'APPOINTMENT LETTER', shortName: 'Shreeji Co', email: ' Office@Shreeji.in ', terms: 'One\r\nTwo' },
    );
    assert.deepEqual(filter, { key: 'appointmentLetter' });
    assert.equal(letter.email, 'office@shreeji.in');
    assert.equal(letter.terms, 'One\nTwo');
    assert.equal(letter.workingHours, '');

    process.env.CLOUDINARY_CLOUD_NAME = 'shreeji-demo';
    DocumentSettings.findOne = () => ({ lean: async () => null });
    const register = { title: 'Register of wages', contractorName: 'Shreeji', bonusRate: '8.33', epfRate: '12', esiRate: '0.75' };
    for (const signatureImage of [
      'data:image/png;base64,iVBORw0KGgo=',
      'https://example.com/sign.png',
      'https://res.cloudinary.com/other-account/image/upload/v1/shreeji-workflow/signatures/abc.png',
    ]) {
      await assert.rejects(
        updateDocumentSettings({ id: '507f1f77bcf86cd799439099', role: 'admin' }, 'wage-register', { ...register, signatureImage }),
        (error) => error.statusCode === 400 && error.message === 'Signature image must be uploaded through the signature upload.',
      );
    }
    const signatureUrl = 'https://res.cloudinary.com/shreeji-demo/image/upload/v1761200000/shreeji-workflow/signatures/sign_ab12.png';
    const saved = await updateDocumentSettings(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      'wage-register',
      { ...register, signatoryCompany: ' FOR:-SHREEJI CARETAKER COMPANY ', signatoryTitle: 'Proprietor / Manager', signatureImage: signatureUrl },
    );
    assert.equal(saved.signatoryCompany, 'FOR:-SHREEJI CARETAKER COMPANY');
    assert.equal(saved.signatureImage, signatureUrl);
  } finally {
    DocumentSettings.findOneAndUpdate = originalUpdate;
    DocumentSettings.findOne = originalFindOne;
    if (originalCloudName === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
    else process.env.CLOUDINARY_CLOUD_NAME = originalCloudName;
  }
});

test('wage register reproduces the FORM XVII paper figures', async () => {
  const originals = {
    locationFindOne: Location.findOne,
    employeeFind: Employee.find,
    attendanceFind: Attendance.find,
    userFindOne: User.findOne,
    settingsFindOne: DocumentSettings.findOne,
  };
  const organizationId = '507f1f77bcf86cd799439011';
  const locationId = '507f1f77bcf86cd799439099';
  const paper = [
    ['A Pralad Chettri', 'Skilled', 26, 781, 19408],
    ['B Gobinda Chettri', 'Semi-Skilled', 25, 650, 15532],
    ['C Ram Bahadur Chettri', 'Un-skilled', 24, 556, 12754],
    ['D Mani Kumar Chettri', 'Un-skilled', 26, 556, 13817],
    ['E Om Kumari Rai', 'Un-skilled', 26, 556, 13817],
    ['F Ram Bahadur', 'Un-skilled', 26, 556, 13817],
    ['G Aita Rai Subba', 'Un-skilled', 25, 556, 13286],
    ['H Anil Chettri', 'Un-skilled', 26, 556, 13817],
  ];
  const employees = paper.map(([name, skillCategory, , dailySalary], index) => ({
    _id: `507f1f77bcf86cd7994390${String(index + 10)}`,
    name,
    email: `e${index}@example.com`,
    skillCategory,
    dailySalary,
    currency: 'INR',
    epfoApplicable: true,
    esicApplicable: true,
  }));
  const attendance = employees.flatMap((employee, index) => (
    Array.from({ length: paper[index][2] }, () => ({ employeeId: employee._id, status: 'present' }))
  ));
  const location = { _id: locationId, organizationId, workName: 'AMC CONTRACT FOR HORTICULTURE WORK', address: '400/220 KV, RANGPO S/S', designation: 'mali' };

  Location.findOne = () => ({ then: (resolve) => resolve(location), lean: async () => location });
  Employee.find = () => ({ distinct: async () => employees.map(({ _id }) => _id), lean: async () => employees });
  Attendance.find = () => ({ lean: async () => attendance });
  User.findOne = () => ({ select: () => ({ lean: async () => ({ organizationName: 'Powergrid' }) }) });
  DocumentSettings.findOne = () => ({ lean: async () => null });

  try {
    const register = await calculateWageRegister(
      { id: organizationId, role: 'organization' },
      { organizationId, locationId, month: '2026-08' },
    );
    assert.equal(register.periodLabel, 'AUGUST-2026');
    assert.deepEqual(register.rows.map((row) => row.grossPayment), [19408, 15532, 12755, 13817, 13817, 13817, 13286, 13817]);
    assert.equal(register.rows[0].bonus, 1691.49);
    assert.equal(register.rows[0].totalWages, 21997);
    assert.equal(register.rows[0].epf, 2437);
    assert.equal(register.rows[0].esi, 152);
    assert.deepEqual(register.totals, {
      employees: 8,
      workingDays: 204,
      wages: 121624,
      bonus: 10131,
      totalWages: 131755,
      epf: 14596,
      esi: 910,
      grossPayment: 116249,
    });
    assert.equal(
      register.totals.totalWages - register.totals.epf - register.totals.esi,
      register.totals.grossPayment,
    );
    const capped = wageRegisterRow(
      { dailySalary: 1500, paidDays: 26, epfoApplicable: true, esicApplicable: true },
      register.rates,
    );
    assert.equal(capped.wages, 39000);
    assert.equal(capped.bonus, 1749.3);
    assert.equal(capped.epf, 3000);
    assert.equal(capped.esi, 158);

    const paged = await calculateWageRegister(
      { id: organizationId, role: 'organization' },
      { organizationId, locationId, month: '2026-08', page: '2', limit: '5' },
    );
    assert.deepEqual(paged.rows.map((row) => row.serial), [6, 7, 8]);
    assert.equal(paged.totals.grossPayment, 116249);
  } finally {
    Location.findOne = originals.locationFindOne;
    Employee.find = originals.employeeFind;
    Attendance.find = originals.attendanceFind;
    User.findOne = originals.userFindOne;
    DocumentSettings.findOne = originals.settingsFindOne;
  }
});

test('wage register rates of an old month come from the rates valid in that month', async () => {
  const originals = { findOne: DocumentSettings.findOne, findOneAndUpdate: DocumentSettings.findOneAndUpdate };
  const oldRates = { bonusRate: '8.33', bonusWageCeiling: '21000', epfRate: '12', epfWageCeiling: '15000', esiRate: '1.75', esiWageCeiling: '21000' };
  let stored = { key: 'wageRegister', values: { title: 'Register of wages', contractorName: 'Shreeji', ...oldRates, ratesEffectiveFrom: '' }, rateHistory: [] };
  let update;
  DocumentSettings.findOne = () => ({ lean: async () => stored });
  DocumentSettings.findOneAndUpdate = (filter, change) => {
    update = change.$set;
    stored = { ...stored, ...change.$set };
    return { lean: async () => stored };
  };

  try {
    await updateDocumentSettings(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      'wage-register',
      { ...stored.values, bonusRate: '10', epfRate: '13', epfWageCeiling: '25000', esiRate: '0.75', ratesEffectiveFrom: '2026-04' },
    );
    assert.equal(update.values.ratesEffectiveFrom, '2026-04');
    assert.deepEqual(update.rateHistory.map(({ values, fromMonth, toMonth }) => ({ values, fromMonth, toMonth })), [
      { values: oldRates, fromMonth: '', toMonth: '2026-04' },
    ]);

    const march = await getSettingsFor('wage-register', '2026-03');
    assert.deepEqual(
      { bonusRate: march.bonusRate, epfRate: march.epfRate, epfWageCeiling: march.epfWageCeiling, esiRate: march.esiRate },
      { bonusRate: '8.33', epfRate: '12', epfWageCeiling: '15000', esiRate: '1.75' },
    );
    const april = await getSettingsFor('wage-register', '2026-04');
    assert.deepEqual(
      { bonusRate: april.bonusRate, epfRate: april.epfRate, epfWageCeiling: april.epfWageCeiling, esiRate: april.esiRate },
      { bonusRate: '10', epfRate: '13', epfWageCeiling: '25000', esiRate: '0.75' },
    );

    await updateDocumentSettings(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      'wage-register',
      { ...stored.values, bonusRate: '11', ratesEffectiveFrom: '2026-02' },
    );
    assert.equal(update.rateHistory.length, 1, 'rates replaced before they started are not archived');
    assert.equal((await getSettingsFor('wage-register', '2026-03')).bonusRate, '11');
    assert.equal((await getSettingsFor('wage-register', '2026-01')).bonusRate, '8.33');
  } finally {
    DocumentSettings.findOne = originals.findOne;
    DocumentSettings.findOneAndUpdate = originals.findOneAndUpdate;
  }
});

test('bank payments list wage register employees with their column N amount and bank details', async () => {
  const originals = {
    employeeFind: Employee.find,
    attendanceFind: Attendance.find,
    userFind: User.find,
    userFindOne: User.findOne,
    locationFind: Location.find,
    locationFindOne: Location.findOne,
    settingsFindOne: DocumentSettings.findOne,
  };
  const organizationId = '507f1f77bcf86cd799439011';
  const location = {
    _id: '507f1f77bcf86cd799439099',
    organizationId,
    workName: 'AMC Horticulture Work',
    designation: 'mali, helper',
    designations: ['mali', 'helper'],
    posts: [{ workName: 'AMC Horticulture Work', designations: ['mali', 'helper'] }],
  };
  const employees = [
    { _id: '507f1f77bcf86cd799439021', organizationId, locationId: location._id, designation: 'mali', name: 'Nehpal Singh', email: 'n@example.com', dailySalary: 781, epfoApplicable: true, esicApplicable: true, bankName: 'UCO BANK', bankAccountNumber: '03770110094938', bankRoutingCode: 'UCBA0000377' },
    { _id: '507f1f77bcf86cd799439022', organizationId, locationId: location._id, designation: 'mali', name: 'Pawan Kumar', email: 'p@example.com', dailySalary: 650, bankName: '', bankAccountNumber: '', bankRoutingCode: '' },
    { _id: '507f1f77bcf86cd799439023', organizationId, locationId: location._id, designation: 'mali', name: 'Zero Days', email: 'z@example.com', dailySalary: 500, bankName: 'SBI', bankAccountNumber: '1', bankRoutingCode: 'SBIN0000001' },
  ];
  const attendance = [
    ...Array.from({ length: 26 }, () => ({ employeeId: employees[0]._id, organizationId, status: 'present' })),
    ...Array.from({ length: 10 }, () => ({ employeeId: employees[1]._id, organizationId, status: 'present' })),
  ];
  Employee.find = () => ({ distinct: async () => employees.map(({ _id }) => _id), lean: async () => employees });
  Attendance.find = () => ({ lean: async () => attendance });
  User.find = () => ({ select: () => ({ lean: async () => [{ _id: organizationId, organizationName: 'Powergrid' }] }) });
  User.findOne = async () => ({ id: organizationId });
  Location.find = () => ({
    select: (fields) => ({
      lean: async () => {
        const allowed = new Set(String(fields).split(/\s+/).filter(Boolean));
        const picked = {};
        for (const key of allowed) {
          if (key in location) picked[key] = location[key];
        }
        return [picked];
      },
    }),
    lean: async () => [location],
  });
  Location.findOne = async () => location;
  DocumentSettings.findOne = () => ({ lean: async () => null });

  try {
    await assert.rejects(
      calculateBankPayments({ id: organizationId, role: 'organization' }, { month: '2026-09' }),
      (error) => error.statusCode === 403,
    );
    await assert.rejects(calculateBankPayments({ id: 'admin', role: 'admin' }, { month: '2026-13' }), (error) => error.statusCode === 400);

    const result = await calculateBankPayments({ id: 'admin', role: 'admin' }, { month: '2026-09' });
    assert.equal(result.referencePrefix, 'SCC/PNB-NEFT/ SEP-2026/');
    assert.equal(result.letter.accountNumber, '409100C100000077');
    assert.deepEqual(result.rows.map((row) => [row.employeeName, row.amount, row.missingBankDetails]), [
      ['Nehpal Singh', 19408, false],
      ['Pawan Kumar', 7041, true],
    ]);
    assert.equal(result.rows[0].accountNumber, '03770110094938');
    assert.equal(result.rows[0].ifsc, 'UCBA0000377');
    assert.equal(result.rows[0].locationName, 'AMC Horticulture Work');
    assert.equal(result.rows[0].organizationName, 'Powergrid');
    assert.deepEqual(result.summary, { employees: 2, total: 26449, missingBankDetails: 1, banks: 1 });

    const searched = await calculateBankPayments({ id: 'admin', role: 'admin' }, { month: '2026-09', search: 'ucba', page: '1', limit: '10' });
    assert.deepEqual(searched.rows.map((row) => row.employeeName), ['Nehpal Singh']);
    assert.deepEqual(searched.pagination, { page: 1, limit: 10, total: 1, totalPages: 1 });
    const oneEmployee = await calculateBankPayments({ id: 'admin', role: 'admin' }, { month: '2026-09', employeeIds: employees[0]._id });
    assert.deepEqual(oneEmployee.rows.map((row) => row.employeeName), ['Nehpal Singh']);
    assert.equal(oneEmployee.summary.employees, 1);
    assert.equal(oneEmployee.summary.total, 19408);
  } finally {
    Employee.find = originals.employeeFind;
    Attendance.find = originals.attendanceFind;
    User.find = originals.userFind;
    User.findOne = originals.userFindOne;
    Location.find = originals.locationFind;
    Location.findOne = originals.locationFindOne;
    DocumentSettings.findOne = originals.settingsFindOne;
  }
});

test('location lists filter, paginate and summarize on the server', async () => {
  const originalCount = Location.countDocuments;
  const originalDistinct = Location.distinct;
  const originalFind = Location.find;
  const organizationId = '507f1f77bcf86cd799439011';
  let listFilter;
  let skipped;
  let limited;
  Location.countDocuments = async (filter) => (filter.$or ? 12 : filter.status === 'active' ? 7 : 20);
  Location.distinct = async () => ['plumber', '', 'cook'];
  Location.find = (filter) => {
    listFilter = filter;
    return {
      sort: () => ({
        skip: (value) => {
          skipped = value;
          return {
            limit: async (value) => {
              limited = value;
              return [{ _id: '507f1f77bcf86cd799439031', organizationId, workName: 'Site', name: 'Site', status: 'active', designation: 'cook' }];
            },
          };
        },
      }),
    };
  };

  try {
    const result = await listLocations(
      { id: organizationId, role: 'organization' },
      organizationId,
      { search: 'si', status: 'active', designation: 'Cook', page: '2', limit: '5' },
    );
    assert.equal(listFilter.status, 'active');
    assert.deepEqual(listFilter.designation, /^Cook$/i);
    assert.equal(listFilter.$or.length, 5);
    assert.equal(skipped, 5);
    assert.equal(limited, 5);
    assert.deepEqual(result.pagination, { page: 2, limit: 5, total: 12, totalPages: 3 });
    assert.deepEqual(result.summary, { total: 20, active: 7, inactive: 13 });
    assert.deepEqual(result.designations, ['cook', 'plumber']);
    assert.equal(result.locations[0].workName, 'Site');
  } finally {
    Location.countDocuments = originalCount;
    Location.distinct = originalDistinct;
    Location.find = originalFind;
  }
});

test('organization users cannot list locations for another organization', async () => {
  await assert.rejects(
    listLocations(
      { id: '507f1f77bcf86cd799439011', role: 'organization' },
      '507f1f77bcf86cd799439012',
    ),
    (error) => error.statusCode === 403,
  );
});

test('employee lists reject malformed location filters', async () => {
  await assert.rejects(
    listEmployees(
      { id: '507f1f77bcf86cd799439011', role: 'organization' },
      { locationId: 'invalid-id' },
    ),
    (error) => error.statusCode === 400 && error.message === 'Invalid location id.',
  );
});

test('attendance and payroll reject malformed location filters', async () => {
  const organization = { id: '507f1f77bcf86cd799439011', role: 'organization' };
  await assert.rejects(
    listAttendance(organization, { locationId: 'invalid-id' }),
    (error) => error.statusCode === 400 && error.message === 'Invalid location id.',
  );
  await assert.rejects(
    calculatePayroll(organization, {
      locationId: 'invalid-id',
      fromDate: '2026-10-01',
      toDate: '2026-10-20',
    }),
    (error) => error.statusCode === 400 && error.message === 'Invalid location id.',
  );
});

test('admins create a location only for an existing organization', async () => {
  const originalFindOne = User.findOne;
  const originalCreate = Location.create;
  const organizationId = '507f1f77bcf86cd799439011';
  let createdInput;
  User.findOne = async (filter) => {
    assert.deepEqual(filter, { _id: organizationId, role: 'organization' });
    return { id: organizationId };
  };
  Location.create = async (input) => {
    createdInput = input;
    return {
      ...input,
      _id: '507f1f77bcf86cd799439012',
      toObject() { return this; },
    };
  };
  const originalMasterFindOne = MasterData.findOne;
  MasterData.findOne = () => ({ lean: async () => ({ type: 'designation', name: 'Cook', code: 'cook' }) });

  try {
    const location = await createLocation(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      organizationId,
      {
        workName: '  Kitchen work ',
        opNumber: ' OP-42 ',
        name: '  Main office ',
        address: '  1 Main Street  ',
        designation: 'cook',
      },
    );
    assert.deepEqual(createdInput, {
      workName: 'Kitchen work',
      opNumber: 'OP-42',
      name: 'Main office',
      loaReference: '',
      address: '1 Main Street',
      designation: 'Cook',
      status: 'active',
      organizationId,
    });
    assert.equal(location.id, '507f1f77bcf86cd799439012');
    assert.equal(location.organizationId, organizationId);
  } finally {
    User.findOne = originalFindOne;
    Location.create = originalCreate;
    MasterData.findOne = originalMasterFindOne;
  }
});

test('admins can update location details within the owning organization', async () => {
  const originalFindOne = User.findOne;
  const originalLocationFindOne = Location.findOne;
  const organizationId = '507f1f77bcf86cd799439011';
  const locationId = '507f1f77bcf86cd799439012';
  const location = {
    _id: locationId,
    organizationId,
    workName: 'Old work',
    opNumber: '',
    name: 'Old site',
    address: '',
    designation: 'cook',
    status: 'active',
    async save() {},
    toObject() { return this; },
  };
  User.findOne = async () => ({ id: organizationId });
  Location.findOne = async (filter) => {
    assert.deepEqual(filter, { _id: locationId, organizationId });
    return location;
  };
  const originalMasterFindOne = MasterData.findOne;
  MasterData.findOne = () => ({ lean: async () => ({ type: 'designation', name: 'Plumber', code: 'plumber' }) });

  try {
    const updated = await updateLocation(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      organizationId,
      locationId,
      { workName: 'New work', opNumber: 'OP-9', name: 'New site', address: '1 Main Street', designation: 'plumber' },
    );
    assert.equal(updated.workName, 'New work');
    assert.equal(updated.opNumber, 'OP-9');
    assert.equal(updated.name, 'New site');
    assert.equal(updated.designation, 'Plumber');
  } finally {
    User.findOne = originalFindOne;
    Location.findOne = originalLocationFindOne;
    MasterData.findOne = originalMasterFindOne;
  }
});

test('deleting a location clears employee placement but keeps employee records', async () => {
  const originalFindOne = User.findOne;
  const originalLocationFindOne = Location.findOne;
  const originalEmployeeUpdateMany = Employee.updateMany;
  const organizationId = '507f1f77bcf86cd799439011';
  const locationId = '507f1f77bcf86cd799439012';
  let employeeUpdate;
  let locationDeleted = false;
  const location = {
    _id: locationId,
    organizationId,
    workName: 'Kitchen work',
    opNumber: '',
    name: 'Main site',
    address: '',
    designation: 'cook',
    status: 'active',
    async deleteOne() { locationDeleted = true; },
    toObject() { return this; },
  };
  User.findOne = async () => ({ id: organizationId });
  Location.findOne = async () => location;
  Employee.updateMany = async (filter, update) => {
    employeeUpdate = { filter, update };
  };

  try {
    await deleteLocation({ id: '507f1f77bcf86cd799439099', role: 'admin' }, organizationId, locationId);
    assert.deepEqual(employeeUpdate, {
      filter: { organizationId, locationId },
      update: { $set: { locationId: null, locationAssignedAt: null } },
    });
    assert.equal(locationDeleted, true);
  } finally {
    User.findOne = originalFindOne;
    Location.findOne = originalLocationFindOne;
    Employee.updateMany = originalEmployeeUpdateMany;
  }
});

test('employee creation rejects a designation that does not match its location', async () => {
  const originalLocationFindOne = Location.findOne;
  const originalLocationFindById = Location.findById;
  const organizationId = '507f1f77bcf86cd799439011';
  const locationId = '507f1f77bcf86cd799439012';
  Location.findOne = async () => ({ id: locationId });
  Location.findById = () => ({ select: async () => ({ designation: 'cook' }) });

  try {
    await assert.rejects(
      createEmployee(
        { id: organizationId, role: 'organization' },
        {
          name: 'Employee',
          email: 'employee@example.com',
          designation: 'Plumber',
          locationId,
        },
      ),
      (error) => error.statusCode === 400 && error.message === 'Employee designation must match this location (cook).',
    );
  } finally {
    Location.findOne = originalLocationFindOne;
    Location.findById = originalLocationFindById;
  }
});

test('employees at another location can be moved to a matching new location', async () => {
  const originalUserFindOne = User.findOne;
  const originalLocationFindOne = Location.findOne;
  const originalLocationFindById = Location.findById;
  const originalEmployeeFind = Employee.find;
  const originalEmployeeUpdateMany = Employee.updateMany;
  const originalUserFind = User.find;
  const originalMasterDataFind = MasterData.find;
  const organizationId = '507f1f77bcf86cd799439011';
  const newLocationId = '507f1f77bcf86cd799439012';
  const oldLocationId = '507f1f77bcf86cd799439013';
  const employeeId = '507f1f77bcf86cd799439014';
  const employee = {
    _id: employeeId,
    organizationId,
    locationId: oldLocationId,
    designation: 'Cook',
    name: 'Employee',
    email: 'employee@example.com',
    status: 'active',
  };
  let assignmentFilter;
  let assignmentUpdate;
  User.findOne = async () => ({ id: organizationId, organizationName: 'Example Org', governmentType: 'Central', area: 'A - Inside city' });
  User.find = () => ({ select: () => ({ lean: async () => [] }) });
  MasterData.find = () => ({ select: () => ({ lean: async () => [] }) });
  Location.findOne = async () => ({ id: newLocationId });
  Location.findById = () => ({ select: async () => ({ designation: 'cook' }) });
  Employee.find = (filter) => {
    if (filter.status === 'active') {
      assignmentFilter = filter;
      return Promise.resolve([employee]);
    }
    return { populate: async () => [{ ...employee, locationId: newLocationId }] };
  };
  Employee.updateMany = async (filter, update) => {
    assignmentUpdate = { filter, update };
  };

  try {
    const assigned = await assignEmployees(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      { organizationId, locationId: newLocationId, employeeIds: [employeeId] },
    );
    assert.equal(assignmentFilter.locationId.$ne, newLocationId);
    assert.equal(assignmentFilter.designation.test(employee.designation), true);
    assert.deepEqual(assignmentFilter.$or[2], { organizationId });
    assert.deepEqual(assignmentUpdate.filter, assignmentFilter);
    assert.equal(assignmentUpdate.update.$set.organizationId, organizationId);
    assert.equal(assignmentUpdate.update.$set.locationId, newLocationId);
    assert.ok(assignmentUpdate.update.$set.locationAssignedAt instanceof Date);
    assert.equal(assigned[0].locationId, newLocationId);
  } finally {
    User.findOne = originalUserFindOne;
    Location.findOne = originalLocationFindOne;
    Location.findById = originalLocationFindById;
    Employee.find = originalEmployeeFind;
    Employee.updateMany = originalEmployeeUpdateMany;
    User.find = originalUserFind;
    MasterData.find = originalMasterDataFind;
  }
});

function excelAttendanceFile(rows) {
  const XLSX = require('xlsx');
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Attendance');
  return {
    originalname: 'attendance.xlsx',
    mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
  };
}

test('organization users cannot parse or bulk upload attendance', async () => {
  const organization = { id: '507f1f77bcf86cd799439011', role: 'organization' };
  await assert.rejects(
    parseAttendanceSheet(organization, { date: '2026-10-20' }),
    (error) => error.statusCode === 403,
  );
  await assert.rejects(
    bulkMarkAttendance(organization, { date: '2026-10-20', entries: [] }),
    (error) => error.statusCode === 403,
  );
});

test('attendance sheet matching uses father name when employee names are the same', () => {
  const employees = [
    { _id: '507f1f77bcf86cd799439021', name: 'Ram Bahadur Chettri', parentName: 'Nar Bahadur' },
    { _id: '507f1f77bcf86cd799439022', name: 'Ram Bahadur Chettri', parentName: 'Tek Bahadur' },
  ];
  const matched = matchExtractedEmployee(
    { name: 'RAM BAHADUR CHETTRI', parentName: 'NAR BAHADUR' },
    employees,
  );
  assert.equal(matched.match, 'exact');
  assert.equal(String(matched.employee._id), '507f1f77bcf86cd799439021');

  const ambiguous = matchExtractedEmployee(
    { name: 'RAM BAHADUR CHETTRI', parentName: '' },
    employees,
  );
  assert.equal(ambiguous.match, 'ambiguous');
  assert.equal(ambiguous.employee, null);
});

test('attendance sheet parser reads the selected day column', () => {
  const rows = parseSheetMatrix([
    ['S.no', 'Name of Employees', 'category', 1, 20, 21],
    [1, 'Prakash Chettri', 'Skilled', '', 'P', ''],
    [2, 'Unknown Worker', 'Un-skilled', '', 'A', ''],
    [3, 'Total', '', '', '', ''],
  ], '2026-10-20');
  assert.deepEqual(rows, [
    { extractedName: 'PRAKASH CHETTRI', extractedParentName: '', status: 'present' },
    { extractedName: 'UNKNOWN WORKER', extractedParentName: '', status: 'absent' },
  ]);
});

test('attendance sheet period is detected from the register heading', () => {
  assert.equal(detectSheetPeriod('Register of Attendance\nPeriod: October 2026').label, 'October 2026');
  assert.equal(detectSheetPeriod('Month: 09/2026').label, 'September 2026');
  assert.equal(detectSheetPeriod('For the month of Sept, 2026').label, 'September 2026');
  assert.equal(detectSheetPeriod('Name of Employees'), null);
});

test('admins parse attendance sheets against location employees', async () => {
  const originalUserFind = User.findOne;
  const originalLocationFind = Location.findOne;
  const originalEmployeeFind = Employee.find;
  const originalAttendanceFind = Attendance.find;
  const organizationId = '507f1f77bcf86cd799439011';
  const locationId = '507f1f77bcf86cd799439012';
  const employees = [
    { _id: '507f1f77bcf86cd799439021', name: 'Prakash Chettri', parentName: '' },
    { _id: '507f1f77bcf86cd799439022', name: 'Ram Bahadur Chettri', parentName: 'Nar Bahadur' },
  ];

  User.findOne = async () => ({ id: organizationId });
  Location.findOne = async () => ({ _id: locationId, organizationId, designation: 'cook' });
  Employee.find = (filter) => {
    if (filter.locationId) return { distinct: async () => employees.map(({ _id }) => _id) };
    return { sort: () => ({ lean: async () => employees }) };
  };
  Attendance.find = () => ({ lean: async () => [{ employeeId: '507f1f77bcf86cd799439021', status: 'present' }] });

  try {
    const result = await parseAttendanceSheet(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      {
        organizationId,
        locationId,
        date: '2026-10-20',
        file: excelAttendanceFile([
          ['Period: September 2026'],
          ['S.no', 'Name of Employees', 'category', 20],
          [1, 'Prakash Chettri', 'Skilled', 'P'],
          [2, 'Ram Bahadur Chettri S/O: Nar Bahadur', 'Un-skilled', 'A'],
          [3, 'Missing Person', 'Un-skilled', 'P'],
        ]),
      },
    );
    assert.equal(result.rows[0].match, 'exact');
    assert.equal(result.rows[0].alreadyMarked, true);
    assert.equal(result.rows[1].employeeId, '507f1f77bcf86cd799439022');
    assert.equal(result.rows[1].status, 'absent');
    assert.equal(result.rows[2].match, 'unmatched');
    assert.equal(result.dayColumn, 20);
    assert.equal(result.selectedPeriod.label, 'October 2026');
    assert.equal(result.sheetPeriod.label, 'September 2026');
    assert.match(result.warning, /September 2026.*October 2026/);
  } finally {
    User.findOne = originalUserFind;
    Location.findOne = originalLocationFind;
    Employee.find = originalEmployeeFind;
    Attendance.find = originalAttendanceFind;
  }
});

test('attendance sheet upload rejects missing date and location', async () => {
  const admin = { id: '507f1f77bcf86cd799439099', role: 'admin' };
  const file = excelAttendanceFile([['Name', 'Status'], ['Prakash Chettri', 'P']]);
  await assert.rejects(
    parseAttendanceSheet(admin, {
      organizationId: '507f1f77bcf86cd799439011',
      locationId: '507f1f77bcf86cd799439012',
      file,
    }),
    (error) => error.statusCode === 400 && error.message === 'Enter a valid attendance date.',
  );
  await assert.rejects(
    bulkMarkAttendance(admin, {
      organizationId: '507f1f77bcf86cd799439011',
      date: '2026-10-20',
      entries: [{ employeeId: '507f1f77bcf86cd799439021', status: 'present' }],
    }),
    (error) => error.statusCode === 400 && error.message === 'A valid location id is required.',
  );
});

test('attendance sheet upload rejects unsupported files', async () => {
  await assert.rejects(
    parseAttendanceSheet(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      {
        organizationId: '507f1f77bcf86cd799439011',
        locationId: '507f1f77bcf86cd799439012',
        date: '2026-10-20',
        file: { originalname: 'notes.txt', mimetype: 'text/plain', buffer: Buffer.from('no') },
      },
    ),
    (error) => error.statusCode === 400 && error.message === 'Upload a PDF, Excel, CSV, or image attendance sheet.',
  );
});

test('bulk attendance upload skips existing employee and date records', async () => {
  const originalUserFind = User.findOne;
  const originalLocationFind = Location.findOne;
  const originalEmployeeFind = Employee.find;
  const originalAttendanceFind = Attendance.find;
  const originalInsertMany = Attendance.insertMany;
  const organizationId = '507f1f77bcf86cd799439011';
  const locationId = '507f1f77bcf86cd799439012';
  const presentId = '507f1f77bcf86cd799439021';
  const absentId = '507f1f77bcf86cd799439022';
  let inserted;

  User.findOne = async () => ({ id: organizationId });
  Location.findOne = async () => ({ _id: locationId, organizationId, designation: 'cook' });
  Employee.find = (filter) => {
    if (filter.locationId) return { distinct: async () => [presentId, absentId] };
    return {
      sort: () => ({
        lean: async () => [
          { _id: presentId, name: 'Prakash Chettri', parentName: '' },
          { _id: absentId, name: 'Ram Bahadur Chettri', parentName: 'Nar Bahadur' },
        ],
      }),
    };
  };
  Attendance.find = () => ({
    select() { return this; },
    lean: async () => [{ employeeId: presentId, date: '2026-10-20' }],
  });
  Attendance.insertMany = async (docs) => {
    inserted = docs;
    return docs;
  };

  try {
    const result = await bulkMarkAttendance(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      {
        organizationId,
        locationId,
        date: '2026-10-20',
        entries: [
          { employeeId: presentId, status: 'present' },
          { employeeId: absentId, status: 'absent' },
          { employeeId: '507f1f77bcf86cd799439099', status: 'present' },
        ],
      },
    );
    assert.deepEqual(result, { saved: 1, updated: 0, skippedDuplicates: 1, skippedInvalid: 1, skippedBlocked: 0 });
    assert.equal(inserted.length, 1);
    assert.equal(String(inserted[0].employeeId), absentId);
    assert.equal(inserted[0].status, 'absent');
  } finally {
    User.findOne = originalUserFind;
    Location.findOne = originalLocationFind;
    Employee.find = originalEmployeeFind;
    Attendance.find = originalAttendanceFind;
    Attendance.insertMany = originalInsertMany;
  }
});

test('monthly sheet parser reads every day column', () => {
  const { rows, dayColumns } = parseSheetMatrixMonth([
    ['Period: October 2026'],
    ['S.no', 'Name of Employees', "Father's name", 'category', 1, 2, 3, 'Total Present'],
    [1, 'Ram Bahadur Chettri', 'Dutt Ram', 'Skilled', 'P', 'A', '', 1],
    [2, 'Total', '', '', '', '', '', ''],
  ], '2026-10', 31);
  assert.deepEqual(dayColumns, [1, 2, 3]);
  assert.deepEqual(rows, [{
    extractedName: 'RAM BAHADUR CHETTRI',
    extractedParentName: 'DUTT RAM',
    days: {
      1: { status: 'present', confidence: 'high', mark: 'P' },
      2: { status: 'absent', confidence: 'high', mark: 'A' },
    },
    matrixRow: 2,
  }]);
});

test('register marks map symbols, leave codes and custom symbols to statuses', () => {
  const read = (mark, options) => interpretMark(mark, options);
  assert.equal(read(''), null);
  assert.equal(read('✓').status, 'present');
  assert.equal(read('√').status, 'present');
  assert.equal(read('✗').status, 'absent');
  assert.equal(read('x').status, 'absent');
  assert.equal(read('PR').status, 'present');
  assert.equal(read('AB').status, 'absent');
  assert.equal(read('L').status, 'leave');
  assert.equal(read('CL').status, 'casual_leave');
  assert.equal(read('SL').status, 'sick_leave');
  assert.equal(read('PL').status, 'paid_leave');
  assert.equal(read('WO').status, 'weekly_off');
  assert.equal(read('H').status, 'holiday');
  assert.equal(read('Half-day').status, 'half_day');
  assert.equal(read('hd').status, 'half_day');
  assert.equal(read('D', { symbols: new Map([['D', 'present']]) }).status, 'present');
});

test('unclear, conflicting and low-confidence marks need review instead of a guess', () => {
  const unknown = interpretMark('Ramesh');
  assert.equal(unknown.status, 'needs_review');
  assert.equal(unknown.confidence, 'low');
  assert.equal(interpretMark('P\nA').status, 'needs_review');
  assert.equal(interpretMark('O').status, 'needs_review');
  const faint = interpretMark('P', { ocrConfidence: 30 });
  assert.equal(faint.status, 'needs_review');
  assert.equal(faint.suggested, 'present');
  assert.equal(interpretMark('P', { ocrConfidence: 62 }).confidence, 'medium');
  assert.equal(interpretMark('P', { ocrConfidence: 90 }).confidence, 'high');
  assert.equal(interpretMark('V').confidence, 'medium');
});

test('attendance totals use each day status, not the number of marked cells', () => {
  const stats = summarizeAttendance(
    ['present', 'present', 'half_day', 'absent', 'paid_leave', 'casual_leave', 'weekly_off', 'holiday'],
    10,
  );
  assert.equal(stats.workingDays, 8);
  assert.equal(stats.presentDays, 2);
  assert.equal(stats.halfDays, 1);
  assert.equal(stats.absentDays, 1);
  assert.equal(stats.paidLeaves, 1);
  assert.equal(stats.otherLeaves, 1);
  assert.equal(stats.weeklyOffs, 1);
  assert.equal(stats.holidays, 1);
  assert.equal(stats.paidDays, 3.5);
  assert.equal(stats.attendancePercentage, 31.25);
});

test('a month counts every marked working and paid day', () => {
  const stats = summarizeAttendance([...Array(26).fill('present'), 'paid_leave'], 31);
  assert.equal(stats.presentDays, 26);
  assert.equal(stats.workingDays, 31);
  assert.equal(stats.paidDays, 27);
  assert.equal(stats.attendancePercentage, 83.87);
});

test('payroll pays every marked day in each month of a longer period', async () => {
  const originals = { employeeFind: Employee.find, attendanceFind: Attendance.find, userFind: User.find };
  const organizationId = '507f1f77bcf86cd799439011';
  const employee = { _id: '507f1f77bcf86cd799439031', name: 'Ram', email: 'ram@example.com', organizationId, dailySalary: 100, status: 'active' };
  const workingDates = (month, count) => Array.from({ length: 31 }, (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`)
    .filter((date) => !Number.isNaN(Date.parse(date)) && new Date(`${date}T00:00:00Z`).getUTCMonth() + 1 === Number(month.slice(5)) && new Date(`${date}T00:00:00Z`).getUTCDay() !== 0)
    .slice(0, count);
  const attendance = [...workingDates('2026-01', 27), ...workingDates('2026-02', 20)]
    .map((date) => ({ employeeId: employee._id, date, status: 'present' }));
  Employee.find = () => ({ lean: async () => [employee] });
  Attendance.find = () => ({ lean: async () => attendance });
  User.find = () => ({ select: () => ({ lean: async () => [] }) });

  try {
    const payroll = await calculatePayroll({ role: 'admin' }, { organizationId: undefined, fromDate: '2026-01-01', toDate: '2026-02-28' });
    assert.equal(payroll.lines[0].presentDays, 47);
    assert.equal(payroll.lines[0].paidDays, 47);
    assert.equal(payroll.lines[0].grossPay, 4700);
  } finally {
    Employee.find = originals.employeeFind;
    Attendance.find = originals.attendanceFind;
    User.find = originals.userFind;
  }
});

test('admins import a whole month and future days are skipped', async () => {
  const originalUserFind = User.findOne;
  const originalLocationFind = Location.findOne;
  const originalEmployeeFind = Employee.find;
  const originalAttendanceFind = Attendance.find;
  const organizationId = '507f1f77bcf86cd799439011';
  const locationId = '507f1f77bcf86cd799439012';
  const employeeId = '507f1f77bcf86cd799439021';
  const employees = [{ _id: employeeId, name: 'Prakash Chettri', parentName: '' }];
  const now = new Date();
  const month = now.toISOString().slice(0, 7);
  const today = Number(now.toISOString().slice(8, 10));
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const dayHeaders = Array.from({ length: daysInMonth }, (_, index) => index + 1);

  User.findOne = async () => ({ id: organizationId });
  Location.findOne = async () => ({ _id: locationId, organizationId, designation: 'cook' });
  Employee.find = (filter) => {
    if (filter.locationId) return { distinct: async () => [employeeId] };
    return { sort: () => ({ lean: async () => employees }) };
  };
  Attendance.find = () => ({ lean: async () => [{ employeeId, date: `${month}-01`, status: 'absent' }] });

  try {
    const result = await parseAttendanceMonth(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      {
        organizationId,
        locationId,
        month,
        timeZone: 'UTC',
        file: excelAttendanceFile([
          ['S.no', 'Name of Employees', ...dayHeaders],
          [1, 'Prakash Chettri', ...dayHeaders.map(() => 'P')],
        ]),
      },
    );
    assert.equal(result.lastImportableDay, today);
    assert.equal(result.rows[0].marks.length, today);
    assert.ok(result.rows[0].marks.every((mark) => mark === 'present'));
    assert.equal(result.rows[0].existing[0], 'absent');
    assert.equal(result.skippedFutureDays.length, daysInMonth - today);

    await assert.rejects(
      parseAttendanceMonth(
        { id: '507f1f77bcf86cd799439099', role: 'admin' },
        {
          organizationId,
          locationId,
          month,
          timeZone: 'UTC',
          file: excelAttendanceFile([['Name', 'Status'], ['Prakash Chettri', 'P']]),
        },
      ),
      (error) => error.statusCode === 400 && /No day columns/.test(error.message),
    );
    await assert.rejects(
      parseAttendanceMonth(
        { id: '507f1f77bcf86cd799439099', role: 'admin' },
        { organizationId, locationId, month: '2099-12', timeZone: 'UTC', file: excelAttendanceFile([['Name']]) },
      ),
      (error) => error.statusCode === 400 && /future month/.test(error.message),
    );
  } finally {
    User.findOne = originalUserFind;
    Location.findOne = originalLocationFind;
    Employee.find = originalEmployeeFind;
    Attendance.find = originalAttendanceFind;
  }
});

test('bulk attendance accepts a date on each entry', async () => {
  const originalUserFind = User.findOne;
  const originalLocationFind = Location.findOne;
  const originalEmployeeFind = Employee.find;
  const originalAttendanceFind = Attendance.find;
  const originalInsertMany = Attendance.insertMany;
  const originalBulkWrite = Attendance.bulkWrite;
  const organizationId = '507f1f77bcf86cd799439011';
  const locationId = '507f1f77bcf86cd799439012';
  const employeeId = '507f1f77bcf86cd799439021';
  let inserted = [];

  User.findOne = async () => ({ id: organizationId });
  Location.findOne = async () => ({ _id: locationId, organizationId, designation: 'cook' });
  Employee.find = (filter) => {
    if (filter.locationId) return { distinct: async () => [employeeId] };
    return { sort: () => ({ lean: async () => [{ _id: employeeId, name: 'Prakash Chettri' }] }) };
  };
  Attendance.find = () => ({
    select() { return this; },
    lean: async () => [{ employeeId, date: '2026-10-02' }],
  });
  Attendance.insertMany = async (docs) => {
    inserted = docs;
    return docs;
  };

  try {
    const result = await bulkMarkAttendance(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      {
        organizationId,
        locationId,
        entries: [
          { employeeId, status: 'present', date: '2026-10-01' },
          { employeeId, status: 'absent', date: '2026-10-02' },
          { employeeId, status: 'present', date: '2026-10-01' },
          { employeeId, status: 'present', date: 'bad' },
        ],
      },
    );
    assert.deepEqual(result, { saved: 1, updated: 0, skippedDuplicates: 1, skippedInvalid: 2, skippedBlocked: 0 });
    assert.equal(inserted[0].date, '2026-10-01');

    let writes = [];
    Attendance.bulkWrite = async (operations) => {
      writes = operations;
      return { matchedCount: operations.length };
    };
    const replaced = await bulkMarkAttendance(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      {
        organizationId,
        locationId,
        entries: [{ employeeId, status: 'present', date: '2026-10-02', replace: true }],
      },
    );
    assert.deepEqual(replaced, { saved: 0, updated: 1, skippedDuplicates: 0, skippedInvalid: 0, skippedBlocked: 0 });
    assert.equal(writes[0].updateOne.filter.date, '2026-10-02');
    assert.equal(writes[0].updateOne.update.$set.status, 'present');
    await assert.rejects(
      bulkMarkAttendance({ id: '507f1f77bcf86cd799439099', role: 'admin' }, {
        organizationId,
        locationId,
        entries: [{ employeeId, status: 'present' }],
      }),
      (error) => error.statusCode === 400 && error.message === 'Enter a valid attendance date.',
    );
  } finally {
    User.findOne = originalUserFind;
    Location.findOne = originalLocationFind;
    Employee.find = originalEmployeeFind;
    Attendance.find = originalAttendanceFind;
    Attendance.insertMany = originalInsertMany;
    Attendance.bulkWrite = originalBulkWrite;
  }
});

function queryResult(doc) {
  return Object.assign(Promise.resolve(doc), { lean: async () => doc });
}

test('attendance register requires a month and location', async () => {
  await assert.rejects(
    getAttendanceRegister({ id: '507f1f77bcf86cd799439011', role: 'organization' }, { month: '2026-10' }),
    (error) => error.statusCode === 400,
  );
  const admin = { id: '507f1f77bcf86cd799439099', role: 'admin' };
  await assert.rejects(
    getAttendanceRegister(admin, { month: '2026-13', locationId: '507f1f77bcf86cd799439012' }),
    (error) => error.statusCode === 400,
  );
  await assert.rejects(
    getAttendanceRegister(admin, { month: '2026-10' }),
    (error) => error.statusCode === 400,
  );
});

test('attendance register builds the monthly Form XVI grid', async () => {
  const originalUserFind = User.findOne;
  const originalLocationFind = Location.findOne;
  const originalEmployeeFind = Employee.find;
  const originalAttendanceFind = Attendance.find;
  const originalSettingsFind = DocumentSettings.findOne;
  const organizationId = '507f1f77bcf86cd799439011';
  const locationId = '507f1f77bcf86cd799439012';
  const ramId = '507f1f77bcf86cd799439021';
  const omId = '507f1f77bcf86cd799439022';
  const disabledId = '507f1f77bcf86cd799439023';
  const employees = [
    { _id: omId, name: 'Om Kumari Rai', parentName: '', skillCategory: 'Un-skilled', status: 'active' },
    { _id: ramId, name: 'Ram Bahadur Chettri', parentName: 'Dutt Ram', skillCategory: 'Skilled', status: 'active' },
    { _id: disabledId, name: 'Zed Former', parentName: '', skillCategory: '', status: 'disabled' },
  ];
  let attendanceFilter;

  User.findOne = () => queryResult({ id: organizationId, _id: organizationId, organizationName: 'Powergrid' });
  DocumentSettings.findOne = () => ({ lean: async () => null });
  Location.findOne = () => queryResult({
    _id: locationId,
    organizationId,
    designation: 'event',
    workName: 'AMC contract for horticulture work',
    name: 'Rangpo S/S',
    address: 'Rangpo',
    opNumber: 'LOA-123',
  });
  Employee.find = (filter) => {
    if (filter.locationId) return { distinct: async () => employees.map(({ _id }) => _id) };
    return { sort: () => ({ lean: async () => employees }) };
  };
  Attendance.find = (filter) => {
    attendanceFilter = filter;
    return {
      lean: async () => [
        { employeeId: ramId, date: '2026-09-01', status: 'present' },
        { employeeId: ramId, date: '2026-09-02', status: 'absent' },
        { employeeId: ramId, date: '2026-09-30', status: 'present' },
        { employeeId: omId, date: '2026-09-15', status: 'present' },
      ],
    };
  };

  try {
    const register = await getAttendanceRegister(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      { organizationId, locationId, month: '2026-09' },
    );
    assert.deepEqual(attendanceFilter.date, { $gte: '2026-09-01', $lte: '2026-09-30' });
    assert.equal(register.periodLabel, 'September 2026');
    assert.equal(register.daysInMonth, 30);
    assert.equal(register.organizationName, 'Powergrid');
    assert.equal(register.location.opNumber, 'LOA-123');
    assert.equal(register.rows.length, 2);

    const ram = register.rows.find((row) => row.employeeId === ramId);
    assert.equal(ram.parentName, 'Dutt Ram');
    assert.equal(ram.days.length, 30);
    assert.equal(ram.days[0], 'P');
    assert.equal(ram.days[1], 'A');
    assert.equal(ram.days[2], '');
    assert.equal(ram.days[29], 'P');
    assert.equal(ram.totalPresent, 2);
    assert.equal(register.rows.find((row) => row.employeeId === omId).days[14], 'P');
    assert.equal(register.totalMandays, 3);
    assert.deepEqual(register.rows.map((row) => row.serial), [1, 2]);
  } finally {
    User.findOne = originalUserFind;
    Location.findOne = originalLocationFind;
    Employee.find = originalEmployeeFind;
    Attendance.find = originalAttendanceFind;
    DocumentSettings.findOne = originalSettingsFind;
  }
});

test('blocking an employee records the block date and unblocking clears it', async () => {
  const originalFindById = Employee.findById;
  const originalFindOneAndUpdate = Employee.findOneAndUpdate;
  const employeeId = '507f1f77bcf86cd799439012';
  const admin = { id: '507f1f77bcf86cd799439099', role: 'admin' };
  let currentStatus = 'active';
  let change;

  Employee.findById = () => ({ select: async () => ({ status: currentStatus }) });
  Employee.findOneAndUpdate = (filter, update) => {
    change = update.$set;
    return { populate: async () => ({ _id: employeeId, name: 'Ramesh', email: 'r@example.com', status: change.status, disabledOn: change.disabledOn }) };
  };

  try {
    const blocked = await updateEmployee(admin, employeeId, { status: 'disabled', timeZone: 'Asia/Kolkata' });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    assert.equal(change.disabledOn, today);
    assert.equal(blocked.disabledOn, today);

    currentStatus = 'disabled';
    await updateEmployee(admin, employeeId, { status: 'disabled', name: 'Ramesh K' });
    assert.equal('disabledOn' in change, false);

    await updateEmployee(admin, employeeId, { status: 'active' });
    assert.equal(change.disabledOn, '');
  } finally {
    Employee.findById = originalFindById;
    Employee.findOneAndUpdate = originalFindOneAndUpdate;
  }
});

test('payroll keeps work done before the block date and drops blocked employees with no work', async () => {
  const originalAttendanceFind = Attendance.find;
  const originalEmployeeFind = Employee.find;
  const ids = ['507f1f77bcf86cd799439031', '507f1f77bcf86cd799439032', '507f1f77bcf86cd799439033'];
  Attendance.find = () => ({
    lean: async () => [
      { employeeId: ids[1], status: 'present', date: '2026-10-01' },
      { employeeId: ids[1], status: 'present', date: '2026-10-14' },
      { employeeId: ids[1], status: 'present', date: '2026-10-15' },
    ],
  });
  Employee.find = () => ({
    lean: async () => [
      { _id: ids[0], name: 'Active', email: 'a@example.com', dailySalary: 100, status: 'active' },
      { _id: ids[1], name: 'Blocked mid month', email: 'b@example.com', dailySalary: 100, status: 'disabled', disabledOn: '2026-10-15' },
      { _id: ids[2], name: 'Blocked idle', email: 'c@example.com', dailySalary: 100, status: 'disabled', disabledOn: '2026-10-02' },
    ],
  });

  try {
    const payroll = await calculatePayroll(
      { id: '507f1f77bcf86cd799439011', role: 'organization' },
      { fromDate: '2026-10-01', toDate: '2026-10-31' },
    );
    assert.deepEqual(payroll.lines.map(({ employeeId, presentDays, grossPay }) => ({ employeeId, presentDays, grossPay })), [
      { employeeId: ids[0], presentDays: 0, grossPay: 0 },
      { employeeId: ids[1], presentDays: 2, grossPay: 200 },
    ]);
  } finally {
    Attendance.find = originalAttendanceFind;
    Employee.find = originalEmployeeFind;
  }
});

test('bulk attendance skips days on or after an employee was blocked', async () => {
  const originalUserFind = User.findOne;
  const originalLocationFind = Location.findOne;
  const originalEmployeeFind = Employee.find;
  const originalAttendanceFind = Attendance.find;
  const originalInsertMany = Attendance.insertMany;
  const organizationId = '507f1f77bcf86cd799439011';
  const locationId = '507f1f77bcf86cd799439012';
  const employeeId = '507f1f77bcf86cd799439021';
  let inserted = [];

  User.findOne = async () => ({ id: organizationId });
  Location.findOne = async () => ({ _id: locationId, organizationId, designation: 'cook' });
  Employee.find = (filter) => {
    if (filter.locationId) return { distinct: async () => [employeeId] };
    return { sort: () => ({ lean: async () => [{ _id: employeeId, name: 'Prakash', status: 'disabled', disabledOn: '2026-10-15' }] }) };
  };
  Attendance.find = () => ({ select() { return this; }, lean: async () => [] });
  Attendance.insertMany = async (docs) => {
    inserted = docs;
    return docs;
  };

  try {
    const result = await bulkMarkAttendance(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      {
        organizationId,
        locationId,
        entries: [
          { employeeId, status: 'present', date: '2026-10-14' },
          { employeeId, status: 'present', date: '2026-10-15' },
          { employeeId, status: 'present', date: '2026-10-16' },
        ],
      },
    );
    assert.deepEqual(result, { saved: 1, updated: 0, skippedDuplicates: 0, skippedInvalid: 0, skippedBlocked: 2 });
    assert.deepEqual(inserted.map(({ date }) => date), ['2026-10-14']);
  } finally {
    User.findOne = originalUserFind;
    Location.findOne = originalLocationFind;
    Employee.find = originalEmployeeFind;
    Attendance.find = originalAttendanceFind;
    Attendance.insertMany = originalInsertMany;
  }
});

test('attendance register only expects attendance until the block date', async () => {
  const originalUserFind = User.findOne;
  const originalLocationFind = Location.findOne;
  const originalEmployeeFind = Employee.find;
  const originalAttendanceFind = Attendance.find;
  const originalSettingsFind = DocumentSettings.findOne;
  const organizationId = '507f1f77bcf86cd799439011';
  const locationId = '507f1f77bcf86cd799439012';
  const activeId = '507f1f77bcf86cd799439021';
  const midMonthId = '507f1f77bcf86cd799439022';
  const earlierId = '507f1f77bcf86cd799439023';
  const employees = [
    { _id: activeId, name: 'Active', status: 'active' },
    { _id: midMonthId, name: 'Blocked mid month', status: 'disabled', disabledOn: '2026-09-11' },
    { _id: earlierId, name: 'Blocked earlier', status: 'disabled', disabledOn: '2026-08-01' },
  ];

  User.findOne = () => queryResult({ id: organizationId, _id: organizationId, organizationName: 'Powergrid' });
  DocumentSettings.findOne = () => ({ lean: async () => null });
  Location.findOne = () => queryResult({ _id: locationId, organizationId, designation: 'event' });
  Employee.find = (filter) => {
    if (filter.locationId) return { distinct: async () => employees.map(({ _id }) => _id) };
    return { sort: () => ({ lean: async () => employees }) };
  };
  Attendance.find = () => ({
    lean: async () => [
      { employeeId: midMonthId, date: '2026-09-01', status: 'present' },
      { employeeId: midMonthId, date: '2026-09-12', status: 'present' },
    ],
  });

  try {
    const register = await getAttendanceRegister(
      { id: '507f1f77bcf86cd799439099', role: 'admin' },
      { organizationId, locationId, month: '2026-09' },
    );
    assert.deepEqual(register.rows.map((row) => row.employeeId), [activeId, midMonthId]);
    const blocked = register.rows.find((row) => row.employeeId === midMonthId);
    assert.equal(blocked.totalPresent, 1);
    assert.equal(blocked.days[11], '');
    assert.equal(blocked.disabledOn, '2026-09-11');
    // September 2026 has 30 days. The blocked employee counts only 1–10 Sep.
    assert.deepEqual(
      { employees: register.summary.employees, present: register.summary.present, absent: register.summary.absent, unmarked: register.summary.unmarked },
      { employees: 2, present: 1, absent: 0, unmarked: 30 + 9 },
    );
    assert.equal(register.summary.workingDays, 30 + 10);
  } finally {
    User.findOne = originalUserFind;
    Location.findOne = originalLocationFind;
    Employee.find = originalEmployeeFind;
    Attendance.find = originalAttendanceFind;
    DocumentSettings.findOne = originalSettingsFind;
  }
});

test('PDF registers are rebuilt into columns from text positions', () => {
  const text = (str, x, y, width = 4) => ({ str, x, y, width });
  const dayX = (day) => 200 + day * 15;
  const header = [text('S.no', 30, 470, 14), text('Name of Employees', 80, 470, 62), ...[1, 2, 3, 4, 5, 6].map((day) => text(String(day), dayX(day), 470)), text('TOTAL', 320, 474, 22)];
  const row = (serial, name, parent, marks, y) => [
    text(String(serial), 34, y),
    text(name, 48, y + 3.7, 60),
    text(parent, 48, y - 3.7, 26),
    ...marks.map((mark, index) => (mark ? text(mark, dayX(index + 1), y) : null)).filter(Boolean),
  ];
  const matrix = pdfPagesToMatrix([[
    text('For the month of November 2026', 500, 520, 200),
    ...header,
    ...row(1, 'SUNITA PATEL', 'S/o Ram', ['', 'P', 'A', 'P', 'P', 'P'], 450),
    ...row(2, 'RAMESH KUMAR', 'S/o Hari', ['', 'A', 'P', 'P', 'P', 'A'], 430),
    text('Total Mandays', 250, 410, 40),
  ]]);
  const parsed = parseSheetMatrixMonth(matrix, '2026-11', 30);
  assert.deepEqual(parsed.dayColumns, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(parsed.rows.map((row) => ({
    extractedName: row.extractedName,
    extractedParentName: row.extractedParentName,
    days: Object.fromEntries(Object.entries(row.days).map(([day, reading]) => [day, reading.status])),
  })), [
    { extractedName: 'SUNITA PATEL', extractedParentName: 'RAM', days: { 2: 'present', 3: 'absent', 4: 'present', 5: 'present', 6: 'present' } },
    { extractedName: 'RAMESH KUMAR', extractedParentName: 'HARI', days: { 2: 'absent', 3: 'present', 4: 'present', 5: 'present', 6: 'absent' } },
  ]);
});

test('PDF registers keep short left-aligned names out of the serial number column', () => {
  const text = (str, x, y, width = 3.61) => ({ str, x, y, width });
  const dayX = (day) => 220 + day * 15;
  const header = [text('S.no', 27, 472, 14.09), text('Name of Employees', 76.97, 472, 61.77), text('category', 182, 472, 27), ...[1, 2, 3, 4, 5].map((day) => text(String(day), dayX(day), 472))];
  const row = (serial, name, width, y) => [
    text(String(serial), 32.23, y),
    text(name, 48.19, y, width),
    text('Un-skilled', 181.42, y, 28.53),
    ...['P', 'P', 'A', 'P', 'P'].map((mark, index) => text(mark, dayX(index + 1), y)),
  ];
  const matrix = pdfPagesToMatrix([[
    ...header,
    ...row(1, 'BIKASH RAI', 36.48, 455.75),
    ...row(2, 'SUMAN TAMANG', 53.09, 442.61),
  ]]);
  const parsed = parseSheetMatrixMonth(matrix, '2026-05', 31);
  assert.deepEqual(parsed.rows.map((row) => row.extractedName), ['BIKASH RAI', 'SUMAN TAMANG']);
  assert.deepEqual(matrix.slice(1).map((row) => row[0]), ['1', '2']);
});
