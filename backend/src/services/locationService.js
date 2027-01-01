const mongoose = require('mongoose');
const Location = require('../models/Location');
const Employee = require('../models/Employee');
const User = require('../models/User');
const { httpError } = require('../utils/httpError');
const { resolveMasterValue } = require('./masterDataService');
const { escapeRegex } = require('../utils/validation');
const {
	sameName,
	uniqueNames,
	normalizeLocationPosts,
	locationDesignationNames,
	locationWorkName,
	formatDesignationList,
} = require('../utils/locationPosts');

function publicLocation(location) {
	const value = location.toObject ? location.toObject() : location;
	const posts = normalizeLocationPosts(value);
	const designations = locationDesignationNames(value);
	return {
		id: String(value._id || value.id),
		organizationId: String(value.organizationId?._id || value.organizationId),
		workName: locationWorkName(value) || value.workName || '',
		opNumber: value.opNumber || '',
		employeeId: value.employeeId || '',
		name: value.name,
		address: value.address || '',
		loaReference: value.loaReference || '',
		designation: formatDesignationList(value) || value.designation || '',
		designations,
		posts,
		status: value.status,
		createdAt: value.createdAt,
		updatedAt: value.updatedAt,
	};
}

async function resolveOrganizationId(user, organizationId) {
	if (!mongoose.isValidObjectId(organizationId)) throw httpError(400, 'Invalid organization id.');
	if (user.role !== 'admin') {
		if (String(user.id) !== String(organizationId)) {
			throw httpError(403, 'You do not have access to this organization.');
		}
		return organizationId;
	}

	const organization = await User.findOne({ _id: organizationId, role: 'organization' });
	if (!organization) throw httpError(404, 'Organization not found.');
	return organization.id;
}

/**
 * Resolve location posts from organization posts. Designations are taken automatically
 * from each selected organization post — the client only chooses which posts apply.
 */
async function resolvePostsFromOrganization(organizationId, inputPosts, { currentPosts = [] } = {}) {
	const organization = await User.findOne({ _id: organizationId, role: 'organization' });
	const orgPosts = organization?.posts || [];
	if (!Array.isArray(inputPosts) || inputPosts.length === 0) {
		throw httpError(400, 'Select at least one post for this location.');
	}
	if (inputPosts.length > 50) throw httpError(400, 'A location can have at most 50 posts.');

	const resolved = [];
	for (const item of inputPosts) {
		const requested = String(item?.workName || '').trim();
		if (!requested) throw httpError(400, 'Every selected post needs a work name.');
		if (resolved.some((post) => sameName(post.workName, requested))) {
			throw httpError(400, `The post "${requested}" is selected more than once.`);
		}
		const orgPost = orgPosts.find((post) => sameName(post.workName, requested));
		const savedPost = currentPosts.find((post) => sameName(post.workName, requested));
		const source = orgPost || savedPost;
		if (!source) {
			throw httpError(400, `"${requested}" is not one of this organization's posts. Add it on the organization first.`);
		}
		const designations = uniqueNames(orgPost?.designations?.length ? orgPost.designations : source.designations);
		if (designations.length === 0) {
			throw httpError(400, `The organization post "${source.workName}" has no designations.`);
		}
		resolved.push({ workName: source.workName, designations });
	}
	return resolved;
}

async function resolveLegacyDesignation(organizationId, workName, designation) {
	const normalizedDesignation = String(designation || '').trim().replace(/\s+/g, ' ');
	if (!normalizedDesignation || normalizedDesignation.length > 100) {
		throw httpError(400, 'Select a valid designation.');
	}
	const normalizedWorkName = String(workName || '').trim();
	if (!normalizedWorkName) throw httpError(400, 'Work name is required.');

	const resolved = await resolveMasterValue('designation', normalizedDesignation);
	const organization = await User.findOne({ _id: organizationId, role: 'organization' });
	const posts = organization?.posts || [];
	if (posts.length > 0) {
		const fits = posts.some((item) => item.designations.some((name) => sameName(name, resolved)));
		if (!fits) {
			throw httpError(400, `"${resolved}" is not one of this organization's designations. Add it to the organization's work names first.`);
		}
	}
	return {
		posts: [{ workName: normalizedWorkName, designations: [resolved] }],
		workName: normalizedWorkName,
		designation: resolved,
		designations: [resolved],
	};
}

function fieldsFromPosts(posts) {
	const designations = uniqueNames(posts.flatMap((post) => post.designations));
	return {
		posts,
		designations,
		designation: designations.join(', '),
		workName: posts.map((post) => post.workName).join(', '),
	};
}

function validateSiteFields(input = {}, { partial = false } = {}) {
	const fields = {};
	const opNumber = typeof input.opNumber === 'string' ? input.opNumber.trim() : '';
	const employeeId = typeof input.employeeId === 'string' ? input.employeeId.trim() : '';
	const name = typeof input.name === 'string' ? input.name.trim() : '';
	const address = typeof input.address === 'string' ? input.address.trim() : '';
	const loaReference = typeof input.loaReference === 'string' ? input.loaReference.trim() : '';
	const status = input.status === undefined && !partial ? 'active' : input.status;

	for (const [key, value, maxLength, label] of [
		['opNumber', opNumber, 50, 'OP number'],
		['employeeId', employeeId, 50, 'Employee ID'],
		['name', name, 500, 'Location'],
		['address', address, 500, 'Address'],
		['loaReference', loaReference, 200, 'LOA / work order reference'],
	]) {
		if (partial && input[key] === undefined) continue;
		if (value.length > maxLength) throw httpError(400, `${label} must be ${maxLength} characters or fewer.`);
		fields[key] = value;
	}
	if (!partial || input.status !== undefined) {
		if (!['active', 'disabled'].includes(status)) throw httpError(400, 'Status must be active or disabled.');
		fields.status = status;
	}
	if ((!partial || input.name !== undefined) && !fields.name) throw httpError(400, 'Location is required.');
	return fields;
}

async function resolveLocation(user, organizationId, locationId) {
	const resolvedOrganizationId = await resolveOrganizationId(user, organizationId);
	if (!mongoose.isValidObjectId(locationId)) throw httpError(400, 'Invalid location id.');
	const location = await Location.findOne({ _id: locationId, organizationId: resolvedOrganizationId });
	if (!location) throw httpError(404, 'Location not found.');
	return { location, organizationId: resolvedOrganizationId };
}

const LOCATION_PAGE_SIZE = 10;
const MAX_LOCATION_PAGE_SIZE = 100;

function positiveInteger(value, fallback) {
	const number = Number(value);
	return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

async function listLocations(user, organizationId, options = {}) {
	const resolvedOrganizationId = await resolveOrganizationId(user, organizationId);
	const search = typeof options.search === 'string' ? options.search.trim().slice(0, 100) : '';
	const status = ['active', 'disabled'].includes(options.status) ? options.status : 'all';
	const designation = typeof options.designation === 'string' ? options.designation.trim().slice(0, 100) : '';
	const limit = Math.min(positiveInteger(options.limit, LOCATION_PAGE_SIZE), MAX_LOCATION_PAGE_SIZE);
	const scope = { organizationId: resolvedOrganizationId };
	const filter = { ...scope };

	if (status !== 'all') filter.status = status;
	if (designation && designation.toLowerCase() !== 'all') {
		const pattern = new RegExp(`^${escapeRegex(designation)}$`, 'i');
		filter.$or = [
			{ designations: pattern },
			{ designation: pattern },
			{ 'posts.designations': pattern },
		];
	}
	if (search) {
		const pattern = new RegExp(escapeRegex(search), 'i');
		const searchClause = {
			$or: [
				{ workName: pattern },
				{ opNumber: pattern },
				{ name: pattern },
				{ address: pattern },
				{ designation: pattern },
				{ designations: pattern },
				{ 'posts.workName': pattern },
				{ 'posts.designations': pattern },
			],
		};
		if (filter.$or) {
			filter.$and = [{ $or: filter.$or }, searchClause];
			delete filter.$or;
		} else {
			Object.assign(filter, searchClause);
		}
	}

	const [total, scopeTotal, scopeActive, flatDesignations, legacyDesignations] = await Promise.all([
		Location.countDocuments(filter),
		Location.countDocuments(scope),
		Location.countDocuments({ ...scope, status: 'active' }),
		Location.distinct('designations', scope),
		Location.distinct('designation', scope),
	]);
	const designations = uniqueNames([
		...flatDesignations,
		...legacyDesignations.flatMap((value) => String(value || '').split(',').map((part) => part.trim())),
	]).sort((left, right) => left.localeCompare(right));
	const totalPages = Math.max(1, Math.ceil(total / limit));
	const page = Math.min(positiveInteger(options.page, 1), totalPages);
	const locations = await Location.find(filter)
		.sort({ name: 1, _id: 1 })
		.skip((page - 1) * limit)
		.limit(limit);

	return {
		locations: locations.map(publicLocation),
		pagination: { page, limit, total, totalPages },
		summary: { total: scopeTotal, active: scopeActive, inactive: scopeTotal - scopeActive },
		designations,
	};
}

async function resolveOrganizationAddress(organizationId) {
	const organization = await User.findOne({ _id: organizationId, role: 'organization' });
	const address = String(organization?.address || '').trim();
	if (!address) {
		throw httpError(400, 'Add an address on the organization before saving a location.');
	}
	if (address.length > 500) throw httpError(400, 'Address must be 500 characters or fewer.');
	return address;
}

async function createLocation(user, organizationId, input) {
	const resolvedOrganizationId = await resolveOrganizationId(user, organizationId);
	let staffing;
	let site;
	if (Array.isArray(input.posts)) {
		const address = await resolveOrganizationAddress(resolvedOrganizationId);
		const posts = await resolvePostsFromOrganization(resolvedOrganizationId, input.posts);
		staffing = fieldsFromPosts(posts);
		site = validateSiteFields({ ...input, name: address, address });
	} else {
		site = validateSiteFields(input);
		staffing = await resolveLegacyDesignation(resolvedOrganizationId, input.workName, input.designation);
	}
	const location = await Location.create({ ...site, ...staffing, organizationId: resolvedOrganizationId });
	return publicLocation(location);
}

async function updateLocation(user, organizationId, locationId, input) {
	const { location } = await resolveLocation(user, organizationId, locationId);

	if (Array.isArray(input.posts)) {
		const address = await resolveOrganizationAddress(location.organizationId);
		const site = validateSiteFields({ ...input, name: address, address }, { partial: true });
		Object.assign(location, site);
		const posts = await resolvePostsFromOrganization(location.organizationId, input.posts, {
			currentPosts: normalizeLocationPosts(location),
		});
		Object.assign(location, fieldsFromPosts(posts));
		location.name = address;
		location.address = address;
	} else {
		const site = validateSiteFields(input, { partial: true });
		Object.assign(location, site);
		if (input.designation !== undefined || input.workName !== undefined) {
			const workName = input.workName !== undefined ? input.workName : location.workName;
			const designation = input.designation !== undefined ? input.designation : locationDesignationNames(location)[0] || location.designation;
			const staffing = await resolveLegacyDesignation(location.organizationId, workName, designation);
			Object.assign(location, staffing);
		}
	}

	await location.save();
	return publicLocation(location);
}

async function deleteLocation(user, organizationId, locationId) {
	const { location } = await resolveLocation(user, organizationId, locationId);
	await Employee.updateMany(
		{ organizationId: location.organizationId, locationId: location._id },
		{ $set: { locationId: null, locationAssignedAt: null } },
	);
	await location.deleteOne();
	return publicLocation(location);
}

// Kept for older unit tests that import validateLocationInput directly.
function validateLocationInput(input = {}, { partial = false } = {}) {
	const fields = validateSiteFields(input, { partial });
	const workName = typeof input.workName === 'string' ? input.workName.trim() : '';
	const designation = typeof input.designation === 'string' ? input.designation : '';
	if (!partial || input.workName !== undefined) {
		if (workName.length > 500) throw httpError(400, 'Work name must be 500 characters or fewer.');
		fields.workName = workName;
		if (!partial && !fields.workName && !Array.isArray(input.posts)) throw httpError(400, 'Work name is required.');
	}
	if (!partial || input.designation !== undefined) {
		const normalizedDesignation = designation.trim().replace(/\s+/g, ' ');
		if ((!partial || input.designation !== undefined) && !Array.isArray(input.posts)) {
			if (!normalizedDesignation || normalizedDesignation.length > 500) {
				throw httpError(400, 'Select a valid designation.');
			}
			fields.designation = normalizedDesignation;
		}
	}
	return fields;
}

module.exports = {
	createLocation,
	deleteLocation,
	listLocations,
	updateLocation,
	validateLocationInput,
	publicLocation,
};
