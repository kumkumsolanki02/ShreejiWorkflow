import api, { ApiError } from './api';

export type StatutoryDocType = 'bank_statement' | 'epf_ecr' | 'esic';

export type StatutoryLocationResult = {
	id: string;
	organizationId: string;
	locationId: string;
	locationName: string;
	locationOpNumber: string;
	month: string;
	docType: StatutoryDocType;
	pageCount: number;
	pageNumbers: number[];
	matchedEmployeeCount: number;
	fileName: string;
	size: number;
	sourceFileNames?: string[];
	expiresAt?: string;
	updatedAt?: string;
};

export type StatutorySourceUpload = {
	id: string;
	month: string;
	docType: StatutoryDocType;
	fileName: string;
	size: number;
	pageCount: number;
	locationCount: number;
	matchedEmployeeCount: number;
	matchedPages: number;
	sourceFileNames: string[];
	cloudinaryUrl?: string;
	mimeType?: string;
	expiresAt?: string;
	updatedAt?: string;
};

export type StatutoryDistributeResult = {
	docType: StatutoryDocType;
	month: string;
	sourceFileNames: string[];
	totalPages: number;
	matchedPages: number;
	locationCount: number;
	employeeCount: number;
	retentionMonths?: number;
	expiresAt?: string;
	warning?: string;
	sources: StatutorySourceUpload[];
	locations: StatutoryLocationResult[];
};

export type StatutoryDocumentsListResponse = {
	documents: StatutoryLocationResult[];
	sources: StatutorySourceUpload[];
};

function contentTypeForFile(fileName = '', mimeType = '') {
	const name = String(fileName || '').toLowerCase();
	const ext = name.includes('.') ? name.split('.').pop() || '' : '';
	if (ext === 'pdf') return 'application/pdf';
	if (ext === 'png') return 'image/png';
	if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
	if (ext === 'webp') return 'image/webp';
	if (ext === 'xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
	if (ext === 'xls') return 'application/vnd.ms-excel';
	if (ext === 'csv') return 'text/csv';
	const mime = String(mimeType || '').split(';')[0].trim().toLowerCase();
	if (mime && mime !== 'application/octet-stream') return mime;
	return 'application/octet-stream';
}

/** Axios blobs often arrive as octet-stream — retype so browsers preview instead of download. */
async function typedBlob(blob: Blob, fileName = '', mimeHint = ''): Promise<Blob> {
	const type = contentTypeForFile(fileName, mimeHint || blob.type);
	if (blob.type === type) return blob;
	const buffer = await blob.arrayBuffer();
	return new Blob([buffer], { type });
}

export async function distributeStatutoryDocuments(input: {
	docType: StatutoryDocType;
	month: string;
	files: File[];
	password?: string;
}): Promise<StatutoryDistributeResult> {
	if (!input.files.length) throw new ApiError('Upload at least one file.');
	const form = new FormData();
	form.append('docType', input.docType);
	form.append('month', input.month);
	if (input.password) form.append('password', input.password);
	for (const file of input.files) form.append('files', file);
	const { data } = await api.post<StatutoryDistributeResult>('/statutory-documents/distribute', form, {
		headers: { 'Content-Type': 'multipart/form-data' },
	});
	return data;
}

export async function listStatutoryDocuments(params: {
	month?: string;
	docType?: StatutoryDocType;
	organizationId?: string;
	locationId?: string;
} = {}): Promise<StatutoryDocumentsListResponse> {
	const { data } = await api.get<StatutoryDocumentsListResponse>('/statutory-documents', { params });
	return {
		documents: data.documents || [],
		sources: data.sources || [],
	};
}

export async function fetchStatutoryDocumentBlob(input: {
	organizationId: string;
	locationId: string;
	month: string;
	docType: StatutoryDocType;
	fileName?: string;
}): Promise<Blob> {
	const { data, headers } = await api.get<Blob>(
		`/statutory-documents/${input.organizationId}/${input.locationId}/${input.month}/${input.docType}/file`,
		{ responseType: 'blob' },
	);
	const headerType = typeof headers['content-type'] === 'string' ? headers['content-type'] : '';
	return typedBlob(data, input.fileName || `${input.docType}.pdf`, headerType);
}

export async function fetchStatutorySourceBlob(sourceId: string, fileName = '', mimeType = ''): Promise<Blob> {
	const { data, headers } = await api.get<Blob>(`/statutory-documents/sources/${sourceId}/file`, {
		responseType: 'blob',
	});
	const headerType = typeof headers['content-type'] === 'string' ? headers['content-type'] : '';
	return typedBlob(data, fileName, mimeType || headerType);
}

export async function deleteStatutorySource(sourceId: string): Promise<{ id: string; fileName: string; deleted: boolean }> {
	const { data } = await api.delete<{ id: string; fileName: string; deleted: boolean }>(
		`/statutory-documents/sources/${sourceId}`,
	);
	return data;
}
