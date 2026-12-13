const { escapeRegex } = require('./validation');

function sameName(left, right) {
	return String(left || '').trim().toLowerCase() === String(right || '').trim().toLowerCase();
}

function uniqueNames(names) {
	const result = [];
	for (const name of names || []) {
		const trimmed = String(name || '').trim();
		if (!trimmed) continue;
		if (!result.some((item) => sameName(item, trimmed))) result.push(trimmed);
	}
	return result;
}

/** Normalize posts from a location document, including legacy single-designation rows. */
function normalizeLocationPosts(location = {}) {
	if (Array.isArray(location.posts) && location.posts.length > 0) {
		return location.posts
			.map((post) => ({
				workName: String(post?.workName || '').trim(),
				designations: uniqueNames(post?.designations),
			}))
			.filter((post) => post.workName && post.designations.length > 0);
	}

	const designation = String(location.designation || '').trim();
	const workName = String(location.workName || '').trim();
	if (!designation) return [];
	return [{ workName: workName || 'Work', designations: [designation] }];
}

function locationDesignationNames(location = {}) {
	if (Array.isArray(location.designations) && location.designations.length > 0) {
		return uniqueNames(location.designations);
	}
	return uniqueNames(normalizeLocationPosts(location).flatMap((post) => post.designations));
}

function locationWorkName(location = {}) {
	const posts = normalizeLocationPosts(location);
	if (posts.length > 0) return posts.map((post) => post.workName).join(', ');
	return String(location.workName || '').trim();
}

function employeeMatchesLocationDesignation(employeeDesignation, location) {
	const allowed = locationDesignationNames(location);
	const value = String(employeeDesignation || '').trim().toLowerCase();
	if (!value || allowed.length === 0) return false;
	return allowed.some((name) => name.toLowerCase() === value);
}

function employeeDesignationMongoFilter(location) {
	const names = locationDesignationNames(location);
	if (names.length === 0) return { designation: /a^/ };
	if (names.length === 1) return { designation: new RegExp(`^${escapeRegex(names[0])}$`, 'i') };
	return { designation: { $in: names.map((name) => new RegExp(`^${escapeRegex(name)}$`, 'i')) } };
}

function formatDesignationList(location) {
	return locationDesignationNames(location).join(', ');
}

module.exports = {
	sameName,
	uniqueNames,
	normalizeLocationPosts,
	locationDesignationNames,
	locationWorkName,
	employeeMatchesLocationDesignation,
	employeeDesignationMongoFilter,
	formatDesignationList,
};
