import api, { ApiError } from './api';

export type StatutoryDocType =
	| 'bank_statement'
	| 'epf_ecr'
	| 'esic'
	| 'payment_confirmation_receipt'
	| 'pf_provisional_challan'
	| 'esic_transaction_details'
	| 'esic_transaction_details_2'
	| 'extra_documents'
	| 'e_invoice';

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

export type EsicTransactionMatch = {
	ready: boolean;
	employerCodes: string[];
	matchedCodes: string[];
	matchedCount: number;
};

export type StatutoryDocumentsListResponse = {
	documents: StatutoryLocationResult[];
	sources: StatutorySourceUpload[];
	esicTransactionMatch?: EsicTransactionMatch;
};

export type BankTransactionStatus =
	| 'EXACT_MATCH'
	| 'REVIEW_REQUIRED'
	| 'UNMATCHED'
	| 'NON_EMPLOYEE_TRANSACTION';

export type BankStatementTransactionRow = {
	id: string;
	month: string;
	sourceFileName: string;
	pageNumber: number;
	rowIndex: number;
	transactionDate: string;
	particulars: string;
	beneficiaryName: string;
	accountNumber: string;
	ifsc: string;
	maskedAccountLast4: string;
	amount: number;
	status: BankTransactionStatus;
	matchingLevel: number;
	matchingMethod: string;
	confidenceScore: number;
	matchingReasons: string[];
	reviewStatus: string;
	matchedEmployeeId: string | null;
	matchedEmployeeName: string;
	organizationId: string | null;
	locationId: string | null;
	locationName: string;
	createdAt?: string;
};

export type BankStatementTransactionsResponse = {
	transactions: BankStatementTransactionRow[];
	summary: {
		total: number;
		exactMatch: number;
		reviewRequired: number;
		unmatched: number;
		nonEmployee: number;
		totalAmount: number;
	};
	pagination: {
		page: number;
		limit: number;
		total: number;
		totalPages: number;
	};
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
		esicTransactionMatch: data.esicTransactionMatch,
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

export async function listBankStatementTransactions(params: {
	month?: string;
	status?: string;
	locationId?: string;
	organizationId?: string;
	search?: string;
	page?: number;
	limit?: number;
} = {}): Promise<BankStatementTransactionsResponse> {
	const { data } = await api.get<BankStatementTransactionsResponse>('/statutory-documents/bank-transactions', { params });
	return {
		transactions: data.transactions || [],
		summary: data.summary || {
			total: 0,
			exactMatch: 0,
			reviewRequired: 0,
			unmatched: 0,
			nonEmployee: 0,
			totalAmount: 0,
		},
		pagination: data.pagination || {
			page: 1,
			limit: params.limit || 10,
			total: data.transactions?.length || 0,
			totalPages: 1,
		},
	};
}

export async function uploadLocationEInvoice(input: {
	organizationId: string;
	locationId: string;
	month: string;
	file: File;
}): Promise<StatutoryLocationResult> {
	const form = new FormData();
	form.append('file', input.file);
	const { data } = await api.post<{ document: StatutoryLocationResult }>(
		`/statutory-documents/${input.organizationId}/${input.locationId}/${input.month}/e-invoice`,
		form,
		{ headers: { 'Content-Type': 'multipart/form-data' } },
	);
	return data.document;
}

export async function deleteLocationEInvoice(input: {
	organizationId: string;
	locationId: string;
	month: string;
}): Promise<{ id: string; fileName: string; deleted: boolean }> {
	const { data } = await api.delete<{ id: string; fileName: string; deleted: boolean }>(
		`/statutory-documents/${input.organizationId}/${input.locationId}/${input.month}/e-invoice`,
	);
	return data;
}

export async function fetchBankStatementCloneBlob(input: {
	organizationId: string;
	locationId: string;
	month: string;
	fileName?: string;
}): Promise<Blob> {
	const { data, headers } = await api.get<Blob>(
		`/statutory-documents/${input.organizationId}/${input.locationId}/${input.month}/bank-statement-clone/file`,
		{ responseType: 'blob' },
	);
	const headerType = typeof headers['content-type'] === 'string' ? headers['content-type'] : '';
	return typedBlob(data, input.fileName || `bank-statement-clone-${input.month}.pdf`, headerType);
}
