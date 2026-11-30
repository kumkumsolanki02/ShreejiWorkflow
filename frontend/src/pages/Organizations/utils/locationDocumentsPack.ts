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
import { downloadBlob } from '../../../utils/pdfOutput';

export type PackDocumentKey = 'attendance' | 'invoice' | 'bank_invoice' | 'wage_register';

export type LocationDocumentsPackInput = {
	organizationId: string;
	locationId: string;
	locationName?: string;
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

const builders: Record<PackDocumentKey, (organizationId: string, locationId: string, month: string) => Promise<Blob>> = {
	attendance: attendanceBlob,
	wage_register: wageBlob,
	bank_invoice: bankBlob,
	invoice: invoiceBlob,
};

const LABELS: Record<PackDocumentKey, string> = {
	attendance: 'Attendance',
	invoice: 'Client invoice',
	bank_invoice: 'Bank invoice',
	wage_register: 'Wage register',
};

/** Builds selected location PDFs and merges them into one downloadable PDF. */
export async function downloadLocationDocumentsPack(input: LocationDocumentsPackInput): Promise<LocationDocumentsPackResult> {
	const { organizationId, locationId, locationName, months, documents, onProgress } = input;
	const merged = await PDFDocument.create();
	const skipped: string[] = [];
	let downloaded = 0;

	for (const month of months) {
		for (const key of documents) {
			const label = `${LABELS[key]} · ${month}`;
			onProgress?.(label);
			try {
				const blob = await builders[key](organizationId, locationId, month);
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
