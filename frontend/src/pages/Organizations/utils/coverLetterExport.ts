import type { CoverLetterSettings } from '../../../services/settingsService';
import { drawPdfSignatureBlock, loadSignatureImage } from '../../Payroll/utils/wageRegisterExport';
import { finishPdf, type PdfAction } from '../../../utils/pdfOutput';

const MONTH_FULL = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const MONTH_SHORT = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

export type CoverLetterDetails = {
	letter: CoverLetterSettings;
	partyAddress: string;
	workTitle: string;
	loaNumber: string;
	loaDate: string;
	sapPo: string;
	invoiceDate: string;
	raBillNo: number;
	month: string;
	opNumber?: string;
};

type PdfDocument = InstanceType<typeof import('jspdf').jsPDF>;

/** yyyy-mm-dd → dd-mm-yyyy */
export function formatCoverDate(value: string) {
	const [year, month, day] = value.split('-');
	return year && month && day ? `${day}-${month}-${year}` : value;
}

export function coverMonthLabel(month: string) {
	const [year, number] = month.split('-').map(Number);
	if (!year || !number) return month;
	return `${MONTH_FULL[number - 1] ?? ''}-${year}`;
}

export function coverMonthShort(month: string) {
	const [year, number] = month.split('-').map(Number);
	if (!year || !number) return month;
	return `${MONTH_SHORT[number - 1] ?? ''}-${year}`;
}

export function raOrdinal(value: number) {
	const absolute = Math.abs(Math.trunc(value));
	const mod100 = absolute % 100;
	if (mod100 >= 11 && mod100 <= 13) return `${absolute}th`;
	switch (absolute % 10) {
		case 1: return `${absolute}st`;
		case 2: return `${absolute}nd`;
		case 3: return `${absolute}rd`;
		default: return `${absolute}th`;
	}
}

export function coverLetterReference(details: Pick<CoverLetterDetails, 'letter' | 'opNumber' | 'month' | 'raBillNo'>) {
	const site = (details.opNumber || '').trim().replace(/^\/+|\/+$/g, '');
	const prefix = details.letter.refPrefix.trim();
	const monthPart = coverMonthShort(details.month);
	const raPart = `RA-${details.raBillNo}`;
	if (site) return `${prefix}${site}/ ${monthPart}/${raPart}`;
	return `${prefix}${monthPart}/${raPart}`;
}

function applyPlaceholders(template: string, values: Record<string, string>) {
	return template.replace(/\{(raOrdinal|workTitle|month)\}/gi, (_, key: string) => values[key] ?? '');
}

function letterheadContact(letter: CoverLetterSettings) {
	const parts: string[] = [];
	if (letter.landline.trim()) parts.push(`Phone No.-${letter.landline.trim()}`);
	if (letter.phone.trim()) parts.push(`Mob-${letter.phone.trim()}`);
	return parts.join(' ');
}

function writeLetterhead(doc: PdfDocument, letter: CoverLetterSettings, margin: number, pageWidth: number) {
	const center = pageWidth / 2;
	const textWidth = pageWidth - margin * 2;
	let y = 18;

	doc.setFont('helvetica', 'bold');
	doc.setFontSize(16);
	doc.text(letter.companyName, center, y, { align: 'center' });
	y += 6;

	doc.setFont('helvetica', 'normal');
	doc.setFontSize(9.5);
	const addressLines = letter.registeredAddress.split('\n').map((line) => line.trim()).filter(Boolean);
	const contact = letterheadContact(letter);
	addressLines.forEach((line, index) => {
		let text = index === 0 ? `Registered address:-${line}` : line;
		if (index === addressLines.length - 1 && contact) text = `${text} ${contact}`;
		const wrapped = doc.splitTextToSize(text, textWidth) as string[];
		doc.text(wrapped, center, y, { align: 'center' });
		y += wrapped.length * 4.4;
	});
	if (!addressLines.length && contact) {
		doc.text(contact, center, y, { align: 'center' });
		y += 4.4;
	}
	if (letter.email.trim()) {
		doc.setFontSize(10);
		doc.text(`Mail to:- ${letter.email.trim()}`, center, y, { align: 'center' });
		y += 5;
	}

	doc.setLineWidth(0.55);
	doc.line(margin - 2, y, pageWidth - margin + 2, y);
	doc.setLineWidth(0.2);
	doc.line(margin - 2, y + 1.1, pageWidth - margin + 2, y + 1.1);
	return y + 7;
}

function writeRefDate(doc: PdfDocument, reference: string, dateText: string, margin: number, pageWidth: number, y: number) {
	doc.setFont('helvetica', 'bold');
	doc.setFontSize(10);
	doc.text(`Ref:- ${reference}`, margin, y);
	doc.text(`Date-${dateText}`, pageWidth - margin, y, { align: 'right' });
	return y + 7;
}

/** Prefer the original 2-line break before "FURNISHED…", otherwise wrap to width. */
function undertakingTitleLines(doc: PdfDocument, title: string, maxWidth: number) {
	const text = title.trim();
	const breakAt = text.search(/\sFURNISHED\b/i);
	if (breakAt > 0) {
		const first = text.slice(0, breakAt).trim();
		const second = text.slice(breakAt).trim();
		doc.setFont('helvetica', 'bold');
		doc.setFontSize(11);
		if (doc.getTextWidth(first) <= maxWidth && doc.getTextWidth(second) <= maxWidth) {
			return [first, second];
		}
	}
	doc.setFont('helvetica', 'bold');
	doc.setFontSize(11);
	return doc.splitTextToSize(text, maxWidth) as string[];
}

function writeUndertakingTitle(doc: PdfDocument, title: string, margin: number, pageWidth: number, y: number) {
	const center = pageWidth / 2;
	const maxWidth = pageWidth - margin * 2;
	const lines = undertakingTitleLines(doc, title, maxWidth);
	doc.setFont('helvetica', 'bold');
	doc.setFontSize(11);
	lines.forEach((line) => {
		doc.text(line, center, y, { align: 'center' });
		y += 5.4;
	});
	return y + 6;
}

function loaLine(details: CoverLetterDetails) {
	const parts = [details.loaNumber.trim()].filter(Boolean);
	if (details.loaDate.trim()) parts.push(`Date-${formatCoverDate(details.loaDate)}`);
	if (details.sapPo.trim()) parts.push(`(SAP -PO-${details.sapPo.trim()})`);
	return parts.join(' ');
}

export async function exportCoverLetterPdf(details: CoverLetterDetails, action: PdfAction = 'download') {
	const { jsPDF } = await import('jspdf');
	const { letter } = details;
	const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
	const pageWidth = doc.internal.pageSize.getWidth();
	const pageHeight = doc.internal.pageSize.getHeight();
	const margin = 14;
	const textWidth = pageWidth - margin * 2;
	const monthLabel = coverMonthLabel(details.month);
	const placeholders = {
		raOrdinal: raOrdinal(details.raBillNo),
		workTitle: details.workTitle.trim(),
		month: monthLabel,
	};
	const reference = coverLetterReference(details);
	const dateText = formatCoverDate(details.invoiceDate);
	const signature = await loadSignatureImage(letter.signatureImage);

	doc.setTextColor(20, 20, 20);
	doc.setDrawColor(30, 30, 30);

	let y = writeLetterhead(doc, letter, margin, pageWidth);
	y = writeRefDate(doc, reference, dateText, margin, pageWidth, y);

	// Match original letter: To, + title bold; organization name/address regular weight.
	doc.setFont('helvetica', 'bold');
	doc.setFontSize(10);
	doc.text('To,', margin, y);
	y += 5;
	if (letter.recipientTitle.trim()) {
		doc.setFont('helvetica', 'bold');
		doc.setFontSize(10);
		doc.text(letter.recipientTitle.trim(), margin, y);
		y += 4.8;
	}
	doc.setFont('helvetica', 'normal');
	doc.setFontSize(10);
	details.partyAddress
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean)
		.forEach((line) => {
			const wrapped = doc.splitTextToSize(line, textWidth * 0.88) as string[];
			wrapped.forEach((part) => {
				doc.text(part, margin, y);
				y += 4.8;
			});
		});

	y += 4;
	doc.setFont('helvetica', 'bold');
	doc.setFontSize(10);
	const subject = doc.splitTextToSize(
		`Sub :- ${applyPlaceholders(letter.subjectTemplate, placeholders)}`,
		textWidth,
	) as string[];
	doc.text(subject, margin, y);
	y += subject.length * 4.8 + 3;

	if (letter.salutation.trim()) {
		doc.setFont('helvetica', 'normal');
		doc.setFontSize(10);
		doc.text(letter.salutation.trim(), margin, y);
		y += 6;
	}

	doc.setFont('helvetica', 'normal');
	doc.setFontSize(10);
	const intro = doc.splitTextToSize(`1. ${applyPlaceholders(letter.introTemplate, placeholders)}`, textWidth) as string[];
	doc.text(intro, margin, y);
	y += intro.length * 4.8 + 3;

	letter.enclosureList
		.split('\n')
		.map((line) => applyPlaceholders(line.trim(), placeholders))
		.filter(Boolean)
		.forEach((line) => {
			doc.text(line, margin + 4, y);
			y += 7.2;
		});

	y += 4;
	if (letter.paymentRequest.trim()) {
		const request = doc.splitTextToSize(`2. ${letter.paymentRequest.trim()}`, textWidth) as string[];
		doc.text(request, margin, y);
		y += request.length * 4.8 + 6;
	}

	if (letter.closing.trim()) {
		doc.text(letter.closing.trim(), margin, y);
		y += 8;
	}

	drawPdfSignatureBlock(doc, {
		x: margin,
		y,
		align: 'left',
		signature,
		maxWidth: 90,
		maxHeight: 34,
		lines: [
			letter.signatoryCompany ? { text: letter.signatoryCompany, bold: true, fontSize: 10 } : null,
			letter.signatoryTitle ? { text: letter.signatoryTitle, bold: true, fontSize: 10 } : null,
		].filter(Boolean) as { text: string; bold?: boolean; fontSize?: number }[],
	});

	doc.addPage();
	y = writeLetterhead(doc, letter, margin, pageWidth);
	y = writeRefDate(doc, reference, dateText, margin, pageWidth, y);
	y += 4;
	y = writeUndertakingTitle(doc, letter.undertakingTitle, margin, pageWidth, y);

	doc.setFont('helvetica', 'bold');
	doc.setFontSize(10);
	const packageLines = doc.splitTextToSize(`Name of the Package :- ${details.workTitle.trim()}`, textWidth) as string[];
	doc.text(packageLines, margin, y);
	y += packageLines.length * 5 + 2;

	const loa = loaLine(details);
	if (loa) {
		const loaWrapped = doc.splitTextToSize(`LOA No. GEM Contract :- ${loa}`, textWidth) as string[];
		doc.text(loaWrapped, margin, y);
		y += loaWrapped.length * 5 + 2;
	}

	const contractor = doc.splitTextToSize(`Name of Contractor :- ${letter.contractorName.trim()}`, textWidth) as string[];
	doc.text(contractor, margin, y);
	y += contractor.length * 5 + 6;

	doc.setFont('helvetica', 'normal');
	const body = doc.splitTextToSize(applyPlaceholders(letter.undertakingBody, placeholders), textWidth) as string[];
	doc.text(body, margin, y);
	y += body.length * 5 + 8;

	if (letter.undertakingDeclaration.trim()) {
		const declaration = doc.splitTextToSize(letter.undertakingDeclaration.trim(), textWidth) as string[];
		doc.text(declaration, margin, y);
		y += declaration.length * 5 + 14;
	}

	const footerTop = Math.min(y, pageHeight - 48);
	doc.setFont('helvetica', 'bold');
	doc.setFontSize(10);
	doc.text(`Date- ${dateText}`, margin, footerTop);
	if (letter.place.trim()) doc.text(`Place- ${letter.place.trim()}`, margin, footerTop + 6);

	const signLines = letter.undertakingSignatory
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean)
		.map((text) => ({ text, bold: true, fontSize: 10 }));
	drawPdfSignatureBlock(doc, {
		x: pageWidth - margin,
		y: footerTop - 2,
		align: 'right',
		signature,
		maxWidth: 90,
		maxHeight: 34,
		lines: signLines,
	});

	return finishPdf(doc, `cover-letter-${details.month}.pdf`, action);
}
