const { v2: cloudinary } = require('cloudinary');
const { httpError } = require('../utils/httpError');

const SIGNATURE_FOLDER = 'shreeji-workflow/signatures';
const STATUTORY_FOLDER = 'shreeji-workflow/statutory';

function cloudName() {
	if (process.env.CLOUDINARY_CLOUD_NAME) return process.env.CLOUDINARY_CLOUD_NAME;
	const match = /@([^/?]+)/.exec(process.env.CLOUDINARY_URL || '');
	return match ? match[1] : '';
}

function isCloudinaryConfigured() {
	return Boolean(process.env.CLOUDINARY_URL || (
		process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET
	));
}

function configure() {
	if (!isCloudinaryConfigured()) {
		throw httpError(503, 'Image uploads are not configured. Add the Cloudinary keys to the backend .env file.');
	}
	if (process.env.CLOUDINARY_CLOUD_NAME) {
		cloudinary.config({
			cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
			api_key: process.env.CLOUDINARY_API_KEY,
			api_secret: process.env.CLOUDINARY_API_SECRET,
			secure: true,
		});
	} else {
		cloudinary.config({ secure: true });
	}
}

/** True for https URLs of images stored in this account's signature folder. */
function isSignatureUrl(value) {
	const name = cloudName();
	if (!name) return false;
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`^https://res\\.cloudinary\\.com/${escaped}/image/upload/(v\\d+/)?${SIGNATURE_FOLDER}/[\\w-]+\\.(png|jpe?g)$`).test(value);
}

function publicIdFromUrl(url) {
	const match = /\/image\/upload\/(?:v\d+\/)?(.+)\.(?:png|jpe?g)$/.exec(url || '');
	return match ? match[1] : null;
}

function uploadSignatureImage(buffer) {
	configure();
	return new Promise((resolve, reject) => {
		const stream = cloudinary.uploader.upload_stream(
			{ folder: SIGNATURE_FOLDER, resource_type: 'image', allowed_formats: ['png', 'jpg', 'jpeg'], overwrite: false },
			(error, result) => {
				if (error || !result) return reject(httpError(502, 'The signature could not be uploaded to Cloudinary. Try again.'));
				return resolve({ url: result.secure_url, publicId: result.public_id, width: result.width, height: result.height });
			},
		);
		stream.end(buffer);
	});
}

async function deleteSignatureImage(url) {
	const publicId = publicIdFromUrl(url);
	if (!publicId || !publicId.startsWith(`${SIGNATURE_FOLDER}/`) || !isCloudinaryConfigured()) return;
	try {
		configure();
		await cloudinary.uploader.destroy(publicId, { resource_type: 'image' });
	} catch (error) {
		console.warn('Unable to delete old signature from Cloudinary:', error.message || error);
	}
}

function extensionOf(fileName = '') {
	const match = /\.([a-z0-9]+)$/i.exec(String(fileName));
	return match ? match[1].toLowerCase() : '';
}

function statutoryResourceType(fileName = '', mimeType = '') {
	const ext = extensionOf(fileName);
	const mime = String(mimeType || '').toLowerCase();
	if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp'].includes(ext)) return 'image';
	return 'raw';
}

function uploadStatutoryFileOnce(buffer, { publicId, fileName, mimeType } = {}) {
	configure();
	const resourceType = statutoryResourceType(fileName, mimeType);
	const ext = extensionOf(fileName);
	return new Promise((resolve, reject) => {
		const options = {
			resource_type: resourceType,
			overwrite: true,
			invalidate: true,
		};
		if (ext && resourceType === 'raw') options.format = ext;
		if (publicId) {
			options.public_id = publicId;
		} else {
			options.folder = STATUTORY_FOLDER;
			options.use_filename = true;
			options.unique_filename = true;
			if (fileName) options.filename_override = fileName;
		}
		const stream = cloudinary.uploader.upload_stream(
			options,
			(error, result) => {
				if (error || !result) {
					return reject(httpError(502, 'The file could not be uploaded to Cloudinary. Try again.'));
				}
				return resolve({
					url: result.secure_url,
					publicId: result.public_id,
					bytes: result.bytes,
					format: result.format,
					resourceType,
				});
			},
		);
		stream.end(buffer);
	});
}

async function uploadStatutoryFile(buffer, options = {}) {
	let lastError;
	for (let attempt = 1; attempt <= 3; attempt += 1) {
		try {
			return await uploadStatutoryFileOnce(buffer, options);
		} catch (error) {
			lastError = error;
			if (attempt < 3) {
				await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
			}
		}
	}
	throw lastError;
}

function getSignedStatutoryDownloadUrl(publicId, resourceType = 'raw') {
	if (!publicId || !isCloudinaryConfigured()) return '';
	configure();
	return cloudinary.utils.private_download_url(String(publicId), '', {
		resource_type: resourceType || 'raw',
		type: 'upload',
	});
}

function uploadStatutoryPdf(buffer, options = {}) {
	return uploadStatutoryFile(buffer, { ...options, fileName: options.fileName || 'document.pdf', mimeType: 'application/pdf' });
}

async function deleteStatutoryPdf(publicId, resourceType = 'raw') {
	if (!publicId || !isCloudinaryConfigured()) return;
	const id = String(publicId);
	if (!id.startsWith(`${STATUTORY_FOLDER}/`) && !id.includes('/statutory/')) return;
	try {
		configure();
		await cloudinary.uploader.destroy(id, { resource_type: resourceType || 'raw', invalidate: true });
	} catch (error) {
		// Older uploads may be image or raw — try the other type once.
		try {
			await cloudinary.uploader.destroy(id, {
				resource_type: resourceType === 'image' ? 'raw' : 'image',
				invalidate: true,
			});
		} catch (secondError) {
			console.warn('Unable to delete statutory file from Cloudinary:', secondError.message || secondError);
		}
	}
}

module.exports = {
	SIGNATURE_FOLDER,
	STATUTORY_FOLDER,
	deleteSignatureImage,
	deleteStatutoryPdf,
	getSignedStatutoryDownloadUrl,
	isCloudinaryConfigured,
	isSignatureUrl,
	statutoryResourceType,
	uploadSignatureImage,
	uploadStatutoryFile,
	uploadStatutoryPdf,
};
