const Location = require('../models/Location');
const MasterData = require('../models/MasterData');
const User = require('../models/User');
const { httpError } = require('../utils/httpError');
const { locationDesignationNames } = require('../utils/locationPosts');
const { currentDateInTimeZone } = require('./attendanceService');
const { createEmployee } = require('./employeeService');

const MAX_ROWS = 500;

// Labels must match the template headers built in frontend/src/pages/Employees/utils/employeeImportTemplate.ts
// ("*" markers and "(...)" hints are ignored when matching).
const COLUMNS = [
	{ field: 'name', label: 'Name of employee' },
	{ field: 'organization', label: 'Organization', kind: 'assignment' },
	{ field: 'location', label: 'Location', kind: 'assignment' },
	{ field: 'email', label: 'Email' },
	{ field: 'phone', label: 'Phone number' },
	{ field: 'parentName', label: "Father's / Mother's name" },
	{ field: 'dateOfBirth', label: 'Date of birth', kind: 'date' },
	{ field: 'address', label: 'Home address' },
	{ field: 'designation', label: 'Designation' },
	{ field: 'employmentType', label: 'Type of employment' },
	{ field: 'skillCategory', label: 'Category of skill' },
	{ field: 'dateOfJoining', label: 'Date of joining', kind: 'date' },
	{ field: 'status', label: 'Account status', kind: 'status' },
	{ field: 'basicPay', label: 'Wages / Basic pay', kind: 'amount' },
	{ field: 'dearnessAllowance', label: 'Dearness allowance', kind: 'amount' },
	{ field: 'currency', label: 'Currency' },
	{ field: 'otherAllowanceAmount', label: 'Other allowance amount', kind: 'amount' },
	{ field: 'otherAllowances', label: 'Other allowances' },
	{ field: 'aadhaarConsent', label: 'Aadhaar consent', kind: 'boolean' },
	{ field: 'aadhaarNumber', label: 'Aadhaar number' },
	{ field: 'establishmentLin', label: 'Establishment LIN' },
	{ field: 'uan', label: 'UAN' },
	{ field: 'esicNumber', label: 'ESIC insurance number' },
	{ field: 'epfoApplicable', label: 'EPFO applicable', kind: 'boolean' },
	{ field: 'esicApplicable', label: 'ESIC applicable', kind: 'boolean' },
	{ field: 'bonusApplicable', label: 'Bonus applicable', kind: 'boolean' },
	{ field: 'bankName', label: 'Bank name' },
	{ field: 'bankBranch', label: 'Branch' },
	{ field: 'bankAccountHolder', label: 'Account holder' },
	{ field: 'bankAccountNumber', label: 'Account number' },
	{ field: 'bankRoutingCode', label: 'IFSC / routing code' },
	{ field: 'duties', label: 'Broad nature of duties' },
	{ field: 'maternityBenefits', label: 'Maternity benefits' },
	{ field: 'otherInformation', label: 'Any other information' },
];

function headerKey(value) {
	return String(value ?? '')
		.replace(/\(.*?\)/g, '')
		.replace(/\*/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase();
}

const COLUMN_BY_KEY = new Map(COLUMNS.map((column) => [headerKey(column.label), column]));

function cellString(value) {
	if (value === null || value === undefined) return '';
	return String(value).trim();
}

function parseDate(value, label) {
	if (value === '' || value === null || value === undefined) return '';
	if (typeof value === 'number') {
		const XLSX = require('xlsx');
		const parts = XLSX.SSF.parse_date_code(value);
		if (!parts) throw httpError(400, `${label}: not a valid date.`);
		return `${parts.y}-${String(parts.m).padStart(2, '0')}-${String(parts.d).padStart(2, '0')}`;
	}
	const text = cellString(value);
	let match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
	let date = match ? { y: match[1], m: match[2], d: match[3] } : null;
	if (!date) {
		match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
		if (match) date = { y: match[3], m: match[2], d: match[1] };
	}
	if (!date) throw httpError(400, `${label}: write the date as DD-MM-YYYY.`);
	const iso = `${date.y}-${date.m.padStart(2, '0')}-${date.d.padStart(2, '0')}`;
	const check = new Date(`${iso}T00:00:00Z`);
	if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== iso) {
		throw httpError(400, `${label}: ${text} is not a real date.`);
	}
	return iso;
}

function parseBoolean(value, label) {
	const text = cellString(value).toLowerCase();
	if (!text) return false;
	if (['yes', 'y', 'true', '1'].includes(text)) return true;
	if (['no', 'n', 'false', '0'].includes(text)) return false;
	throw httpError(400, `${label}: write Yes or No.`);
}

function parseAmount(value, label) {
	if (value === '' || value === null || value === undefined) return 0;
	const amount = typeof value === 'number' ? value : Number(cellString(value).replace(/,/g, ''));
	if (!Number.isFinite(amount)) throw httpError(400, `${label}: write a number, for example 450 or 450.50.`);
	return amount;
}

function parseStatus(value, label) {
	const text = cellString(value).toLowerCase();
	if (!text || text === 'active') return 'active';
	if (['inactive', 'disabled'].includes(text)) return 'disabled';
	throw httpError(400, `${label}: write Active or Inactive.`);
}

function readWorkbookRows(buffer) {
	const XLSX = require('xlsx');
	let workbook;
	try {
		workbook = XLSX.read(buffer, { type: 'buffer' });
	} catch {
		throw httpError(400, 'Unable to read this file. Upload the Excel template (.xlsx).');
	}
	const sheetName = workbook.SheetNames.find((name) => name.trim().toLowerCase() === 'employees') || workbook.SheetNames[0];
	if (!sheetName) throw httpError(400, 'The Excel file is empty.');
	const matrix = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '', raw: true, blankrows: true });

	const headerIndex = matrix.slice(0, 10).findIndex((row) => (row || []).some((cell) => COLUMN_BY_KEY.get(headerKey(cell))?.field === 'name'));
	if (headerIndex < 0) {
		throw httpError(400, 'Could not find the "Name of employee" header. Use the downloaded employee template.');
	}
	const columns = matrix[headerIndex].map((cell) => COLUMN_BY_KEY.get(headerKey(cell)) || null);

	const rows = [];
	matrix.slice(headerIndex + 1).forEach((cells, offset) => {
		const values = {};
		columns.forEach((column, index) => {
			if (column) values[column.field] = (cells || [])[index];
		});
		if (Object.values(values).every((value) => cellString(value) === '')) return;
		if (/@example\.com$/i.test(cellString(values.email))) return;
		rows.push({ rowNumber: headerIndex + offset + 2, values });
	});
	return rows;
}

function normalizeLookupKey(value) {
	return cellString(value).replace(/\s+/g, ' ').toLowerCase();
}

function locationTitle(loc) {
	const posts = Array.isArray(loc.posts) ? loc.posts : [];
	const fromPosts = posts.map((post) => cellString(post?.workName)).filter(Boolean);
	if (fromPosts.length > 0) return fromPosts.join(', ');
	return cellString(loc.workName) || cellString(loc.name);
}

function locationLookupCandidates(loc, orgName) {
	const title = locationTitle(loc);
	const name = cellString(loc.name);
	const workName = cellString(loc.workName);
	const posts = Array.isArray(loc.posts) ? loc.posts : [];
	const postNames = posts.map((post) => cellString(post?.workName)).filter(Boolean);
	const designations = locationDesignationNames(loc);
	const designationList = designations.join(', ');
	const titleWithAddress = title && name && title.toLowerCase() !== name.toLowerCase() ? `${title} — ${name}` : '';
	const titleWithDesignations = title && designationList ? `${title} (${designationList})` : '';
	const candidates = [
		name,
		workName,
		title,
		titleWithAddress,
		titleWithDesignations,
		...postNames,
		...workName.split(',').map((part) => part.trim()),
		orgName ? `${name} (${orgName})` : '',
		orgName ? `${name} - ${orgName}` : '',
		orgName ? `${title} (${orgName})` : '',
		orgName ? `${title} - ${orgName}` : '',
		orgName && titleWithAddress ? `${titleWithAddress} (${orgName})` : '',
		orgName && titleWithDesignations ? `${titleWithDesignations} (${orgName})` : '',
		title && name && title !== name ? `${title} - ${name}` : '',
		workName && name ? `${name} - ${workName}` : '',
		...postNames.flatMap((postName) => ([
			orgName ? `${postName} (${orgName})` : '',
			name && postName.toLowerCase() !== name.toLowerCase() ? `${postName} — ${name}` : '',
			name && postName.toLowerCase() !== name.toLowerCase() ? `${postName} - ${name}` : '',
			orgName && name && postName.toLowerCase() !== name.toLowerCase() ? `${postName} — ${name} (${orgName})` : '',
		])),
		String(loc._id || loc.id || ''),
	];
	return candidates.map(normalizeLookupKey).filter(Boolean);
}

function buildAssignmentLookups(organizations, locations) {
	const orgByKey = new Map();
	const orgNameById = new Map();
	for (const org of organizations) {
		const id = String(org._id);
		const displayName = cellString(org.organizationName || org.name);
		orgNameById.set(id, displayName);
		[org.organizationName, org.name, org.email, id].forEach((candidate) => {
			const key = normalizeLookupKey(candidate);
			if (key && !orgByKey.has(key)) orgByKey.set(key, id);
		});
	}

	const locationsByOrg = new Map();
	const allLocations = [];
	for (const loc of locations) {
		const id = String(loc._id);
		const orgId = String(loc.organizationId);
		const orgName = orgNameById.get(orgId) || '';
		const designations = locationDesignationNames(loc);
		const entry = {
			id,
			organizationId: orgId,
			orgName,
			name: cellString(loc.name),
			workName: cellString(loc.workName),
			title: locationTitle(loc),
			designation: designations.length === 1 ? designations[0] : '',
			designations,
			keys: new Set(locationLookupCandidates(loc, orgName)),
		};
		if (!locationsByOrg.has(orgId)) locationsByOrg.set(orgId, []);
		locationsByOrg.get(orgId).push(entry);
		allLocations.push(entry);
	}

	return { orgByKey, locationsByOrg, allLocations };
}

function entryAllowsDesignation(entry, employeeDesignation) {
	const designationKey = normalizeLookupKey(employeeDesignation);
	if (!designationKey) return true;
	return (entry.designations || []).some((name) => normalizeLookupKey(name) === designationKey);
}

/**
 * Prefer a location that accepts the employee designation.
 * Legacy orgs often have one location per designation with the same address / shared work-name label;
 * if the text match only hits a MALI site but the row is HELPER/COOK, fall back to the fitting site.
 */
function pickLocationEntry(matches, locText, employeeDesignation, orgLocations = []) {
	if (matches.length === 0) return null;

	const designationKey = normalizeLookupKey(employeeDesignation);
	const pool = orgLocations.length > 0 ? orgLocations : matches;

	if (designationKey) {
		const fittingMatches = matches.filter((entry) => entryAllowsDesignation(entry, employeeDesignation));
		if (fittingMatches.length >= 1) return fittingMatches[0];

		const fittingInOrg = pool.filter((entry) => entryAllowsDesignation(entry, employeeDesignation));
		if (fittingInOrg.length === 0) {
			const allowed = [...new Set(pool.flatMap((entry) => entry.designations || []))].join(', ');
			throw httpError(
				400,
				`Designation "${employeeDesignation}" is not used at any location for "${locText}".${allowed ? ` Available: ${allowed}.` : ''}`,
			);
		}

		const matchedAddresses = new Set(matches.map((entry) => normalizeLookupKey(entry.name)).filter(Boolean));
		const sameAddress = fittingInOrg.filter((entry) => matchedAddresses.has(normalizeLookupKey(entry.name)));
		if (sameAddress.length >= 1) return sameAddress[0];

		const matchedTitles = new Set(
			matches.flatMap((entry) => [normalizeLookupKey(entry.title), normalizeLookupKey(entry.workName)].filter(Boolean)),
		);
		const related = fittingInOrg.filter((entry) => (
			matchedTitles.has(normalizeLookupKey(entry.title))
			|| matchedTitles.has(normalizeLookupKey(entry.workName))
			|| (entry.workName || '').split(',').some((part) => matchedTitles.has(normalizeLookupKey(part)))
		));
		if (related.length >= 1) return related[0];

		return fittingInOrg[0];
	}

	if (matches.length === 1) return matches[0];
	throw httpError(
		400,
		`Location "${locText}" matches ${matches.length} sites. Fill the Designation column, or pick the exact label from the template dropdown.`,
	);
}

function findLocationEntryById(lookups, locationId) {
	if (!locationId) return null;
	const id = String(locationId);
	return lookups.allLocations.find((entry) => entry.id === id) || null;
}

function resolveRowAssignment(values, defaultOrganizationId, defaultLocationId, lookups) {
	const orgText = cellString(values.organization);
	const locText = cellString(values.location);
	const employeeDesignation = cellString(values.designation);
	const orgKey = normalizeLookupKey(orgText);
	const locKey = normalizeLookupKey(locText);

	let organizationId = defaultOrganizationId || undefined;
	if (orgKey) {
		const matchedOrgId = lookups.orgByKey.get(orgKey);
		if (!matchedOrgId) {
			throw httpError(400, `Organization "${orgText}" was not found. Pick an organization from the dropdown.`);
		}
		organizationId = matchedOrgId;
	}

	let locationEntry = null;
	if (locKey) {
		if (organizationId) {
			const orgLocations = lookups.locationsByOrg.get(String(organizationId)) || [];
			const matches = orgLocations.filter((entry) => entry.keys.has(locKey));
			if (matches.length === 0) {
				throw httpError(400, `Location "${locText}" was not found in the selected organization.`);
			}
			locationEntry = pickLocationEntry(matches, locText, employeeDesignation, orgLocations);
		} else {
			const matches = lookups.allLocations.filter((entry) => entry.keys.has(locKey));
			if (matches.length === 0) {
				throw httpError(400, `Location "${locText}" was not found. Pick a location from the dropdown.`);
			}
			const orgIds = [...new Set(matches.map((entry) => entry.organizationId))];
			if (orgIds.length > 1) {
				throw httpError(400, `Location "${locText}" exists in multiple organizations. Also fill the Organization column.`);
			}
			organizationId = orgIds[0];
			const orgLocations = lookups.locationsByOrg.get(String(organizationId)) || [];
			locationEntry = pickLocationEntry(matches, locText, employeeDesignation, orgLocations);
		}
	} else if (defaultLocationId) {
		locationEntry = findLocationEntryById(lookups, defaultLocationId);
		if (!locationEntry) {
			throw httpError(400, 'The selected location was not found. Refresh the page and try again.');
		}
		if (organizationId && locationEntry.organizationId !== String(organizationId)) {
			throw httpError(400, 'The selected location does not belong to this organization.');
		}
		organizationId = organizationId || locationEntry.organizationId;
		if (employeeDesignation && !entryAllowsDesignation(locationEntry, employeeDesignation)) {
			const allowed = (locationEntry.designations || []).join(', ');
			throw httpError(
				400,
				`Designation "${employeeDesignation}" is not used at this location.${allowed ? ` Available: ${allowed}.` : ''}`,
			);
		}
	}

	return {
		organizationId,
		locationId: locationEntry ? locationEntry.id : undefined,
		locationDesignation: locationEntry?.designation || '',
	};
}

function toEmployeeInput(values, employmentTypeCodes, { today = '' } = {}) {
	const input = {};
	for (const column of COLUMNS) {
		if (column.kind === 'assignment') continue;
		const raw = values[column.field];
		if (column.kind === 'date') input[column.field] = parseDate(raw, column.label);
		else if (column.kind === 'boolean') input[column.field] = parseBoolean(raw, column.label);
		else if (column.kind === 'amount') input[column.field] = parseAmount(raw, column.label);
		else if (column.kind === 'status') input[column.field] = parseStatus(raw, column.label);
		else input[column.field] = cellString(raw);
	}
	if (input.dateOfJoining && today && input.dateOfJoining > today) {
		throw httpError(
			400,
			`Date of joining (${input.dateOfJoining}) is in the future. Use DD-MM-YYYY (for example 01-10-2026). Excel auto-fill can bump the year on each row — check every joining date.`,
		);
	}
	if (input.dateOfBirth && input.dateOfJoining && input.dateOfBirth > input.dateOfJoining) {
		throw httpError(400, 'Date of birth cannot be after the date of joining.');
	}
	input.currency = input.currency || 'INR';
	input.aadhaarNumber = input.aadhaarNumber.replace(/\s/g, '');
	input.bankRoutingCode = input.bankRoutingCode.toUpperCase();
	const employmentType = input.employmentType.toLowerCase();
	input.employmentType = employmentTypeCodes.get(employmentType) || employmentType;
	input.dailySalary = Math.round((input.basicPay + input.dearnessAllowance + input.otherAllowanceAmount) * 100) / 100;
	// If the Yes/No cells were left blank, turn statutory flags on when the related ID is present
	// (and keep bonus on by default — same as manual Add employee).
	const epfoCell = cellString(values.epfoApplicable);
	const esicCell = cellString(values.esicApplicable);
	const bonusCell = cellString(values.bonusApplicable);
	if (!epfoCell && input.uan) input.epfoApplicable = true;
	if (!esicCell && input.esicNumber) input.esicApplicable = true;
	if (!bonusCell) input.bonusApplicable = true;
	return input;
}

function rowErrorMessage(error) {
	if (error?.code === 11000) return 'An employee with this email already exists.';
	if (error?.statusCode) return error.message;
	if (error?.name === 'ValidationError') return Object.values(error.errors || {})[0]?.message || error.message;
	return 'Unable to save this row.';
}

async function importEmployees(user, file, body = {}) {
	if (user.role !== 'admin') throw httpError(403, 'Only administrators can import employees.');
	if (!file?.buffer?.length) throw httpError(400, 'Choose the filled employee Excel file to upload.');

	const rows = readWorkbookRows(file.buffer);
	if (rows.length === 0) {
		throw httpError(400, 'No employee rows were found. Add your employees below the header; example rows with an @example.com email are ignored.');
	}
	if (rows.length > MAX_ROWS) throw httpError(400, `Upload at most ${MAX_ROWS} employees per file.`);

	const [employmentTypes, organizations, locations] = await Promise.all([
		MasterData.find({ type: 'employmentType' }).select('name code').lean(),
		User.find({ role: 'organization' }).select('_id organizationName name email').lean(),
		Location.find({}).select('_id organizationId name workName designation designations posts status').lean(),
	]);
	const employmentTypeCodes = new Map();
	for (const item of employmentTypes) {
		employmentTypeCodes.set(item.code.toLowerCase(), item.code);
		employmentTypeCodes.set(item.name.trim().toLowerCase(), item.code);
	}
	const assignmentLookups = buildAssignmentLookups(organizations, locations);

	const defaultOrganizationId = typeof body.organizationId === 'string' && body.organizationId ? body.organizationId : undefined;
	const defaultLocationId = typeof body.locationId === 'string' && body.locationId ? body.locationId : undefined;
	if (defaultLocationId) {
		const defaultLocation = findLocationEntryById(assignmentLookups, defaultLocationId);
		if (!defaultLocation) throw httpError(400, 'The selected location was not found. Refresh the page and try again.');
		if (defaultOrganizationId && defaultLocation.organizationId !== String(defaultOrganizationId)) {
			throw httpError(400, 'The selected location does not belong to this organization.');
		}
	}

	const created = [];
	const failed = [];
	for (const { rowNumber, values } of rows) {
		const name = cellString(values.name);
		try {
			const input = toEmployeeInput(values, employmentTypeCodes, {
				today: currentDateInTimeZone(body.timeZone || 'UTC'),
			});
			const { organizationId, locationId, locationDesignation } = resolveRowAssignment(
				values,
				defaultOrganizationId,
				defaultLocationId,
				assignmentLookups,
			);
			if (!organizationId && (defaultOrganizationId || defaultLocationId || cellString(values.organization) || cellString(values.location))) {
				throw httpError(400, 'Could not assign this employee to an organization. Pick Organization/Location from the dropdown.');
			}
			if (!input.designation && locationDesignation) {
				input.designation = locationDesignation;
			}
			if (locationId && !input.designation) {
				const locationEntry = findLocationEntryById(assignmentLookups, locationId);
				const allowed = (locationEntry?.designations || []).join(', ');
				throw httpError(
					400,
					`Fill the Designation column for this location.${allowed ? ` Available: ${allowed}.` : ''}`,
				);
			}
			const employee = await createEmployee(
				user,
				{ ...input, organizationId, locationId, timeZone: body.timeZone },
				{ allowManualPay: true },
			);
			created.push({ row: rowNumber, id: employee.id, name: employee.name });
		} catch (error) {
			failed.push({ row: rowNumber, name, message: rowErrorMessage(error) });
		}
	}

	return { total: rows.length, created: created.length, failed };
}

module.exports = { importEmployees };
