import { PDFDocument } from 'pdf-lib';
import { EmptyDocumentError } from '../../../components/assistant/assistantDocuments';
import { exportRegisterPdf } from '../../Attendance/utils/attendanceRegisterExport';
import { exportBankLetterPdf } from '../../BankInvoice/utils/bankLetterExport';
import { computeTotals } from '../../Invoice/utils/invoiceDocument';
import { exportInvoicePdf } from '../../Invoice/utils/invoiceExport';
import { exportWageRegisterPdf } from '../../Payroll/utils/wageRegisterExport';
import {
	getAttendanceRegister,
	getBankInvoiceLocations,
	getBankPayments,
	getWageRegister,
} from '../../../services/attendanceService';
import { getInvoicePreview, logInvoiceActivity, saveInvoice } from '../../../services/invoiceService';
import { getOrganization } from '../../../services/organizationService';
import { loadDocumentSettings } from '../../../services/settingsService';
import {
	fetchBankStatementCloneBlob,
	fetchStatutoryDocumentBlob,
	type StatutoryDocType,
} from '../../../services/statutoryDocumentService';
import { appendPdfPagesFittedToA4, downloadBlob, printBlob, type PdfAction } from '../../../utils/pdfOutput';
import { exportCoverLetterPdf } from './coverLetterExport';

export type PackDocumentKey =
	| 'cover_letter'
	| 'attendance'
	| 'invoice'
	| 'bank_invoice'
	| 'wage_register'
	| 'bank_statement'
	| 'epf_ecr'
	| 'esic'
	| 'payment_confirmation_receipt'
	| 'pf_provisional_challan'
	| 'esic_transaction_details'
	| 'esic_transaction_details_2'
	| 'extra_documents';

/** Default PDF pack order — Settings → Get all documents can reorder this. */
export const DEFAULT_PACK_DOCUMENT_ORDER: PackDocumentKey[] = [
	'cover_letter',
	'attendance',
	'invoice',
	'bank_invoice',
	'wage_register',
	'bank_statement',
	'epf_ecr',
	'esic',
	'payment_confirmation_receipt',
	'pf_provisional_challan',
	'esic_transaction_details',
	'esic_transaction_details_2',
	'extra_documents',
];

const PACK_DOCUMENT_KEY_SET = new Set<string>(DEFAULT_PACK_DOCUMENT_ORDER);

/** Parse saved comma-separated order; append any missing keys; drop unknowns. */
export function parsePackDocumentOrder(raw?: string | null): PackDocumentKey[] {
	const seen = new Set<string>();
	const ordered: PackDocumentKey[] = [];
	for (const part of String(raw || '').split(/[,\n]+/)) {
		const key = part.trim();
		if (!key || seen.has(key) || !PACK_DOCUMENT_KEY_SET.has(key)) continue;
		seen.add(key);
		ordered.push(key as PackDocumentKey);
	}
	for (const key of DEFAULT_PACK_DOCUMENT_ORDER) {
		if (seen.has(key)) continue;
		ordered.push(key);
	}
	return ordered;
}

export function serializePackDocumentOrder(keys: PackDocumentKey[]) {
	return parsePackDocumentOrder(keys.join(',')).join(',');
}

export type PackStepStatus = 'pending' | 'processing' | 'done' | 'skipped';

export type PackStepEvent = {
	key: PackDocumentKey;
	month: string;
	status: Exclude<PackStepStatus, 'pending'>;
};

export type LocationDocumentsPackInput = {
	organizationId: string;
	locationId: string;
	locationName?: string;
	locationOpNumber?: string;
	/** Location work name for cover letter subject / undertaking package (not postal address). */
	locationWorkName?: string;
	months: string[];
	documents: PackDocumentKey[];
	action?: Extract<PdfAction, 'download' | 'print'>;
	onProgress?: (label: string) => void;
	onStep?: (event: PackStepEvent) => void;
};

export type LocationDocumentsPackResult = {
	downloaded: number;
	skipped: string[];
	fileName: string;
};

function slug(text: string) {
	return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'location';
}

function localToday() {
	const now = new Date();
	return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

async function blobOrThrow(value: Blob | void, label: string): Promise<Blob> {
	if (!(value instanceof Blob)) throw new Error(`Unable to build PDF for ${label}.`);
	return value;
}

async function attendanceBlob(organizationId: string, locationId: string, month: string) {
	const register = await getAttendanceRegister({ organizationId, locationId, month });
	if (!register.rows.length) throw new EmptyDocumentError('No attendance for this month.');
	return blobOrThrow(await exportRegisterPdf(register, 'blob'), 'attendance');
}

async function wageBlob(organizationId: string, locationId: string, month: string) {
	const register = await getWageRegister({ organizationId, locationId, month });
	if (!register.rows.length) throw new EmptyDocumentError('No wage register for this month.');
	return blobOrThrow(await exportWageRegisterPdf(register, 'blob'), 'wage register');
}

async function bankBlob(organizationId: string, locationId: string, month: string) {
	const [payments, locations] = await Promise.all([
		getBankPayments({ month, organizationId, locationIds: [locationId] }),
		getBankInvoiceLocations(month),
	]);
	if (!payments.rows.length) throw new EmptyDocumentError('No bank payments for this month.');
	return blobOrThrow(
		await exportBankLetterPdf({
			letter: payments.letter,
			reference: `${payments.referencePrefix} ${locations.nextReference}`,
			date: localToday(),
			chequeNumber: '',
			rows: payments.rows,
			month: payments.month,
		}, 'blob'),
		'bank invoice',
	);
}

async function invoiceBlob(organizationId: string, locationId: string, month: string) {
	const preview = await getInvoicePreview(organizationId, locationId, month);
	const { setup, settings, period } = preview;
	let invoice = preview.invoice;
	if (!invoice) {
		if (!preview.items.length) throw new EmptyDocumentError('No invoice data for this month.');
		invoice = await saveInvoice(organizationId, locationId, month, {
			invoiceNumber: preview.suggested.invoiceNumber,
			invoiceDate: preview.suggested.invoiceDate,
			raBillNo: preview.suggested.raBillNo,
			items: preview.items,
		});
	}
	const exportDocument = {
		settings,
		period,
		invoiceNumber: invoice.invoiceNumber,
		invoiceDate: invoice.invoiceDate,
		raBillNo: invoice.raBillNo,
		partyName: settings.partyName,
		vendorCode: setup.vendorCode || settings.vendorCode,
		workTitle: setup.workTitle || setup.defaultWorkTitle,
		loaNumber: setup.loaNumber || setup.defaultLoaNumber,
		loaDate: setup.loaDate,
		sapPo: setup.sapPo || setup.defaultSapPo,
		billToNote: setup.billToNote,
		gstLabel: setup.gstLabel,
		gstRate: setup.gstRate,
		items: invoice.items,
		...computeTotals(invoice.items, setup.gstRate),
	};
	const blob = await blobOrThrow(await exportInvoicePdf(exportDocument, 'blob'), 'invoice');
	await logInvoiceActivity(organizationId, locationId, invoice.id, 'pdf').catch(() => null);
	return blob;
}

/** If the same address phrase was pasted many times into one field, keep a single copy. */
function collapseRepeatedPhrase(text: string) {
	const compact = text.replace(/\s+/g, ' ').trim();
	if (!compact) return '';
	const match = compact.match(/^(.{12,}?)(?:\s+\1)+$/);
	return (match?.[1] || compact).trim();
}

function organizationPartyAddress(organization: { organizationName?: string; name?: string; address?: string }) {
	const name = (organization.organizationName || organization.name || '').trim();
	const address = collapseRepeatedPhrase(organization.address || '')
		.split(/\r?\n/)
		.map((line) => collapseRepeatedPhrase(line))
		.filter(Boolean)
		.join('\n');
	if (name && address.toLowerCase().startsWith(name.toLowerCase())) return address;
	return [name, address].filter(Boolean).join('\n');
}

async function bankStatementBlob(
	organizationId: string,
	locationId: string,
	month: string,
) {
	// Prefer the freshly generated Cloned Bank Statement PDF built from saved DB entries.
	try {
		const cloneBlob = await fetchBankStatementCloneBlob({ organizationId, locationId, month });
		if (cloneBlob instanceof Blob && cloneBlob.size > 0) return cloneBlob;
	} catch {
		// Fall back to legacy split bank statement PDF if DB entries aren't present for an older month.
	}
	return statutoryBlob(organizationId, locationId, month, 'bank_statement', 'bank statement');
}

async function statutoryBlob(
	organizationId: string,
	locationId: string,
	month: string,
	docType: StatutoryDocType,
	label: string,
) {
	try {
		const blob = await fetchStatutoryDocumentBlob({ organizationId, locationId, month, docType });
		if (!(blob instanceof Blob) || blob.size === 0) {
			throw new EmptyDocumentError(`No ${label} attached for this month.`);
		}
		return blob;
	} catch (error) {
		if (error instanceof EmptyDocumentError) throw error;
		throw new EmptyDocumentError(`No ${label} attached for this month.`);
	}
}

async function coverLetterBlob(
	organizationId: string,
	locationId: string,
	month: string,
	context: { locationOpNumber?: string; locationWorkName?: string },
) {
	const [preview, organization] = await Promise.all([
		getInvoicePreview(organizationId, locationId, month),
		getOrganization(organizationId),
	]);
	const { setup } = preview;
	let invoice = preview.invoice;
	if (!invoice) {
		if (!preview.items.length) throw new EmptyDocumentError('No cover letter data for this month.');
		invoice = await saveInvoice(organizationId, locationId, month, {
			invoiceNumber: preview.suggested.invoiceNumber,
			invoiceDate: preview.suggested.invoiceDate,
			raBillNo: preview.suggested.raBillNo,
			items: preview.items,
		});
	}
	const partyAddress = organizationPartyAddress(organization);
	if (!partyAddress) throw new EmptyDocumentError('Add the organization address to print the cover letter.');
	// Subject / intro / undertaking package use location work name (not the postal address).
	const workTitle = (
		setup.workTitle
		|| context.locationWorkName
		|| setup.defaultWorkTitle
		|| ''
	).trim();
	if (!workTitle) throw new EmptyDocumentError('Add the location work name to print the cover letter.');
	const letter = await loadDocumentSettings('cover-letter');
	return blobOrThrow(
		await exportCoverLetterPdf({
			letter,
			partyAddress,
			workTitle,
			loaNumber: setup.loaNumber || setup.defaultLoaNumber,
			loaDate: setup.loaDate,
			sapPo: setup.sapPo || setup.defaultSapPo,
			invoiceDate: invoice.invoiceDate,
			raBillNo: invoice.raBillNo,
			month: invoice.month || month,
			opNumber: context.locationOpNumber,
		}, 'blob'),
		'cover letter',
	);
}

type PackBuilder = (
	organizationId: string,
	locationId: string,
	month: string,
	context: { locationOpNumber?: string; locationWorkName?: string },
) => Promise<Blob>;

const builders: Record<PackDocumentKey, PackBuilder> = {
	cover_letter: (organizationId, locationId, month, context) => (
		coverLetterBlob(organizationId, locationId, month, context)
	),
	attendance: (organizationId, locationId, month) => attendanceBlob(organizationId, locationId, month),
	wage_register: (organizationId, locationId, month) => wageBlob(organizationId, locationId, month),
	bank_invoice: (organizationId, locationId, month) => bankBlob(organizationId, locationId, month),
	invoice: (organizationId, locationId, month) => invoiceBlob(organizationId, locationId, month),
	bank_statement: (organizationId, locationId, month) => (
		bankStatementBlob(organizationId, locationId, month)
	),
	epf_ecr: (organizationId, locationId, month) => (
		statutoryBlob(organizationId, locationId, month, 'epf_ecr', 'EPF ECR')
	),
	esic: (organizationId, locationId, month) => (
		statutoryBlob(organizationId, locationId, month, 'esic', 'ESIC statement')
	),
	payment_confirmation_receipt: (organizationId, locationId, month) => (
		statutoryBlob(organizationId, locationId, month, 'payment_confirmation_receipt', 'payment confirmation receipt')
	),
	pf_provisional_challan: (organizationId, locationId, month) => (
		statutoryBlob(organizationId, locationId, month, 'pf_provisional_challan', 'PF provisional challan')
	),
	esic_transaction_details: (organizationId, locationId, month) => (
		statutoryBlob(organizationId, locationId, month, 'esic_transaction_details', 'ESIC transaction details')
	),
	esic_transaction_details_2: (organizationId, locationId, month) => (
		statutoryBlob(organizationId, locationId, month, 'esic_transaction_details_2', 'ESIC transaction details 2')
	),
	extra_documents: (organizationId, locationId, month) => (
		statutoryBlob(organizationId, locationId, month, 'extra_documents', 'extra documents')
	),
};

const LABELS: Record<PackDocumentKey, string> = {
	cover_letter: 'Cover letter',
	attendance: 'Attendance',
	invoice: 'Client invoice',
	bank_invoice: 'Bank invoice',
	wage_register: 'Wage register',
	bank_statement: 'Bank statement',
	epf_ecr: 'EPF ECR',
	esic: 'ESIC statement',
	payment_confirmation_receipt: 'Payment confirmation receipt',
	pf_provisional_challan: 'PF Provisional Challan',
	esic_transaction_details: 'ESIC Transaction Details',
	esic_transaction_details_2: 'ESIC Transaction Details 2',
	extra_documents: 'Extra documents',
};

/** Builds selected location PDFs and merges them into one PDF for download or direct print. */
export async function downloadLocationDocumentsPack(input: LocationDocumentsPackInput): Promise<LocationDocumentsPackResult> {
	const {
		organizationId,
		locationId,
		locationName,
		locationOpNumber,
		locationWorkName,
		months,
		documents,
		action = 'download',
		onProgress,
		onStep,
	} = input;
	const merged = await PDFDocument.create();
	const skipped: string[] = [];
	let downloaded = 0;
	const context = { locationOpNumber, locationWorkName: locationWorkName || locationName };

	for (const month of months) {
		let esicTransactionAttached = false;
		for (const key of documents) {
			const label = `${LABELS[key]} · ${month}`;
			onProgress?.(label);
			onStep?.({ key, month, status: 'processing' });
			const isEsicTransaction = key === 'esic_transaction_details' || key === 'esic_transaction_details_2';
			// Both cards resolve to the same matched receipt PDF. Attach that file once.
			if (isEsicTransaction && esicTransactionAttached) {
				downloaded += 1;
				onStep?.({ key, month, status: 'done' });
				continue;
			}
			try {
				const blob = await builders[key](organizationId, locationId, month, context);
				const bytes = new Uint8Array(await blob.arrayBuffer());
				let source;
				try {
					// Bank statement pages are image-heavy; skip metadata work while merging.
					source = await PDFDocument.load(bytes, {
						ignoreEncryption: true,
						updateMetadata: false,
					});
				} catch (parseError) {
					// One bad upload (image/corrupt PDF) must not abort the whole pack.
					const reason = parseError instanceof Error ? parseError.message : 'unreadable PDF';
					throw new EmptyDocumentError(`Could not merge ${LABELS[key]} (${reason}).`);
				}
				// Challan / ECR / Letter-size uploads are often bigger than A4 — scale each
				// page onto A4 so print/download is not cropped at the edges.
				await appendPdfPagesFittedToA4(merged, source);
				downloaded += 1;
				if (isEsicTransaction) esicTransactionAttached = true;
				onStep?.({ key, month, status: 'done' });
			} catch (error) {
				if (error instanceof EmptyDocumentError) {
					skipped.push(label);
					onStep?.({ key, month, status: 'skipped' });
					continue;
				}
				throw error;
			}
		}
	}

	if (downloaded === 0) {
		return { downloaded: 0, skipped, fileName: '' };
	}

	const site = slug(locationName || 'location');
	const period = months.length === 1 ? months[0] : `${months[0]}_to_${months[months.length - 1]}`;
	const fileName = `documents-${site}-${period}.pdf`;
	onProgress?.(action === 'print' ? 'Opening print…' : 'Merging PDF…');
	const bytes = await merged.save({
		useObjectStreams: true,
		updateFieldAppearances: false,
	});
	const pdfBlob = new Blob([new Uint8Array(bytes)], { type: 'application/pdf' });
	if (action === 'print') printBlob(pdfBlob);
	else downloadBlob(pdfBlob, fileName);
	return { downloaded, skipped, fileName };
}
