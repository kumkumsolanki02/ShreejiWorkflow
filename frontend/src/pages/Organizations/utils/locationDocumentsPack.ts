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
import { downloadBlob } from '../../../utils/pdfOutput';
import { exportCoverLetterPdf } from './coverLetterExport';

export type PackDocumentKey = 'cover_letter' | 'attendance' | 'invoice' | 'bank_invoice' | 'wage_register';

export type LocationDocumentsPackInput = {
	organizationId: string;
	locationId: string;
	locationName?: string;
	locationOpNumber?: string;
	locationAddress?: string;
	months: string[];
	documents: PackDocumentKey[];
	onProgress?: (label: string) => void;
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

async function coverLetterBlob(
	organizationId: string,
	locationId: string,
	month: string,
	context: { locationOpNumber?: string; locationAddress?: string },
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
	const locationAddress = (context.locationAddress || '').trim();
	if (!locationAddress) throw new EmptyDocumentError('Add the location address to print the cover letter.');
	const letter = await loadDocumentSettings('cover-letter');
	return blobOrThrow(
		await exportCoverLetterPdf({
			letter,
			partyAddress,
			workTitle: locationAddress,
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
	context: { locationOpNumber?: string; locationAddress?: string },
) => Promise<Blob>;

const builders: Record<PackDocumentKey, PackBuilder> = {
	cover_letter: (organizationId, locationId, month, context) => (
		coverLetterBlob(organizationId, locationId, month, context)
	),
	attendance: (organizationId, locationId, month) => attendanceBlob(organizationId, locationId, month),
	wage_register: (organizationId, locationId, month) => wageBlob(organizationId, locationId, month),
	bank_invoice: (organizationId, locationId, month) => bankBlob(organizationId, locationId, month),
	invoice: (organizationId, locationId, month) => invoiceBlob(organizationId, locationId, month),
};

const LABELS: Record<PackDocumentKey, string> = {
	cover_letter: 'Cover letter',
	attendance: 'Attendance',
	invoice: 'Client invoice',
	bank_invoice: 'Bank invoice',
	wage_register: 'Wage register',
};

/** Builds selected location PDFs and merges them into one downloadable PDF. */
export async function downloadLocationDocumentsPack(input: LocationDocumentsPackInput): Promise<LocationDocumentsPackResult> {
	const { organizationId, locationId, locationName, locationOpNumber, locationAddress, months, documents, onProgress } = input;
	const merged = await PDFDocument.create();
	const skipped: string[] = [];
	let downloaded = 0;
	const context = { locationOpNumber, locationAddress };

	for (const month of months) {
		for (const key of documents) {
			const label = `${LABELS[key]} · ${month}`;
			onProgress?.(label);
			try {
				const blob = await builders[key](organizationId, locationId, month, context);
				const source = await PDFDocument.load(await blob.arrayBuffer());
				const pages = await merged.copyPages(source, source.getPageIndices());
				pages.forEach((page) => merged.addPage(page));
				downloaded += 1;
			} catch (error) {
				if (error instanceof EmptyDocumentError) {
					skipped.push(label);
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
	onProgress?.('Merging PDF…');
	const bytes = await merged.save();
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	downloadBlob(new Blob([copy], { type: 'application/pdf' }), fileName);
	return { downloaded, skipped, fileName };
}
