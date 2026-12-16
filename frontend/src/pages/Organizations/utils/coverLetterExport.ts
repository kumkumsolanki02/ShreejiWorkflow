import type { CoverLetterSettings } from '../../../services/settingsService';
import { drawPdfSignatureBlock, loadSignatureImage } from '../../Payroll/utils/wageRegisterExport';
import { finishPdf, type PdfAction } from '../../../utils/pdfOutput';

const MONTH_FULL = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const MONTH_SHORT = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** Comfortable A4 letter layout — larger body type and airier line gaps. */
const LAYOUT = {
	margin: 15,
	companySize: 17,
	letterheadSize: 10.5,
	titleSize: 12,
	bodySize: 11.5,
	line: 7.2,
	sectionGap: 6,
	enclosureGap: 8.5,
};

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

/** Keep “Month of NOVEMBER-2026” on one wrap unit so the month does not orphan onto the next line. */
function withProtectedPhrases(text: string) {
	return text
		.replace(/\bMonth of\s+([A-Z]+-\d{4})\b/gi, (_match, month: string) => `Month of\u00A0${month}`)
		.replace(/\bMonth of\s+/gi, 'Month of\u00A0');
}

/** Draw wrapped lines one-by-one so vertical gap matches LAYOUT.line (jsPDF array text uses a tighter factor). */
function writeLines(
	doc: PdfDocument,
	text: string,
	x: number,
	y: number,
	maxWidth: number,
	lineHeight = LAYOUT.line,
) {
	const lines = doc.splitTextToSize(withProtectedPhrases(text), maxWidth) as string[];
	for (const part of lines) {
		doc.text(part, x, y);
		y += lineHeight;
	}
	return y;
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
	doc.setFontSize(LAYOUT.companySize);
	doc.text(letter.companyName, center, y, { align: 'center' });
	y += 7;

	doc.setFont('helvetica', 'normal');
	doc.setFontSize(LAYOUT.letterheadSize);
	const addressLines = letter.registeredAddress.split('\n').map((line) => line.trim()).filter(Boolean);
	const contact = letterheadContact(letter);
	addressLines.forEach((line, index) => {
		let text = index === 0 ? `Registered address:-${line}` : line;
		if (index === addressLines.length - 1 && contact) text = `${text} ${contact}`;
		const wrapped = doc.splitTextToSize(text, textWidth) as string[];
		doc.text(wrapped, center, y, { align: 'center' });
		y += wrapped.length * 5.2;
	});
	if (!addressLines.length && contact) {
		doc.text(contact, center, y, { align: 'center' });
		y += 5.2;
	}
	if (letter.email.trim()) {
		doc.setFontSize(LAYOUT.letterheadSize);
		doc.text(`Mail to:- ${letter.email.trim()}`, center, y, { align: 'center' });
		y += 5.8;
	}

	doc.setLineWidth(0.55);
	doc.line(margin - 2, y, pageWidth - margin + 2, y);
	doc.setLineWidth(0.2);
	doc.line(margin - 2, y + 1.1, pageWidth - margin + 2, y + 1.1);
	return y + 9;
}

function writeRefDate(doc: PdfDocument, reference: string, dateText: string, margin: number, pageWidth: number, y: number) {
	doc.setFont('helvetica', 'bold');
	doc.setFontSize(LAYOUT.bodySize);
	doc.text(`Ref:- ${reference}`, margin, y);
	doc.text(`Date-${dateText}`, pageWidth - margin, y, { align: 'right' });
	return y + 8.5;
}

/** Prefer the original 2-line break before "FURNISHED…", otherwise wrap to width. */
function undertakingTitleLines(doc: PdfDocument, title: string, maxWidth: number) {
	const text = title.trim();
	const breakAt = text.search(/\sFURNISHED\b/i);
	doc.setFont('helvetica', 'bold');
	doc.setFontSize(LAYOUT.titleSize);
	if (breakAt > 0) {
		const first = text.slice(0, breakAt).trim();
		const second = text.slice(breakAt).trim();
		if (doc.getTextWidth(first) <= maxWidth && doc.getTextWidth(second) <= maxWidth) {
			return [first, second];
		}
	}
	return doc.splitTextToSize(text, maxWidth) as string[];
}

function writeUndertakingTitle(doc: PdfDocument, title: string, margin: number, pageWidth: number, y: number) {
	const center = pageWidth / 2;
	const maxWidth = pageWidth - margin * 2;
	const lines = undertakingTitleLines(doc, title, maxWidth);
	doc.setFont('helvetica', 'bold');
	doc.setFontSize(LAYOUT.titleSize);
	lines.forEach((line) => {
		doc.text(line, center, y, { align: 'center' });
		y += 6.4;
	});
	return y + 7;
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
	const margin = LAYOUT.margin;
	const textWidth = pageWidth - margin * 2;
	const { bodySize, line, sectionGap, enclosureGap } = LAYOUT;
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
	doc.setFontSize(bodySize);
	doc.text('To,', margin, y);
	y += line;
	if (letter.recipientTitle.trim()) {
		doc.setFont('helvetica', 'bold');
		doc.setFontSize(bodySize);
		doc.text(letter.recipientTitle.trim(), margin, y);
		y += line;
	}
	doc.setFont('helvetica', 'normal');
	doc.setFontSize(bodySize);
	details.partyAddress
		.split('\n')
		.map((row) => row.trim())
		.filter(Boolean)
		.forEach((row) => {
			const wrapped = doc.splitTextToSize(row, textWidth * 0.9) as string[];
			wrapped.forEach((part) => {
				doc.text(part, margin, y);
				y += line;
			});
		});

	y += sectionGap;
	doc.setFont('helvetica', 'bold');
	doc.setFontSize(bodySize);
	y = writeLines(
		doc,
		`Sub :- ${applyPlaceholders(letter.subjectTemplate, placeholders)}`,
		margin,
		y,
		textWidth,
	);
	y += sectionGap;

	if (letter.salutation.trim()) {
		doc.setFont('helvetica', 'normal');
		doc.setFontSize(bodySize);
		doc.text(letter.salutation.trim(), margin, y);
		y += line + 3;
	}

	doc.setFont('helvetica', 'normal');
	doc.setFontSize(bodySize);
	y = writeLines(
		doc,
		`1. ${applyPlaceholders(letter.introTemplate, placeholders)}`,
		margin,
		y,
		textWidth,
	);
	y += sectionGap;

	letter.enclosureList
		.split('\n')
		.map((row) => applyPlaceholders(row.trim(), placeholders))
		.filter(Boolean)
		.forEach((row) => {
			doc.text(row, margin + 4, y);
			y += enclosureGap;
		});

	y += sectionGap;
	if (letter.paymentRequest.trim()) {
		y = writeLines(doc, `2. ${letter.paymentRequest.trim()}`, margin, y, textWidth);
		y += sectionGap + 2;
	}

	if (letter.closing.trim()) {
		doc.text(letter.closing.trim(), margin, y);
		y += line + 4;
	}

	drawPdfSignatureBlock(doc, {
		x: margin,
		y,
		align: 'left',
		signature,
		maxWidth: 95,
		maxHeight: 36,
		lines: [
			letter.signatoryCompany ? { text: letter.signatoryCompany, bold: true, fontSize: bodySize } : null,
			letter.signatoryTitle ? { text: letter.signatoryTitle, bold: true, fontSize: bodySize } : null,
		].filter(Boolean) as { text: string; bold?: boolean; fontSize?: number }[],
	});

	doc.addPage();
	y = writeLetterhead(doc, letter, margin, pageWidth);
	y = writeRefDate(doc, reference, dateText, margin, pageWidth, y);
	y += sectionGap;
	y = writeUndertakingTitle(doc, letter.undertakingTitle, margin, pageWidth, y);

	doc.setFont('helvetica', 'bold');
	doc.setFontSize(bodySize);
	y = writeLines(doc, `Name of the Package :- ${details.workTitle.trim()}`, margin, y, textWidth);
	y += 3;

	const loa = loaLine(details);
	if (loa) {
		y = writeLines(doc, `LOA No. GEM Contract :- ${loa}`, margin, y, textWidth);
		y += 3;
	}

	y = writeLines(doc, `Name of Contractor :- ${letter.contractorName.trim()}`, margin, y, textWidth);
	y += sectionGap + 2;

	doc.setFont('helvetica', 'normal');
	doc.setFontSize(bodySize);
	y = writeLines(doc, applyPlaceholders(letter.undertakingBody, placeholders), margin, y, textWidth);
	y += sectionGap + 2;

	if (letter.undertakingDeclaration.trim()) {
		y = writeLines(doc, letter.undertakingDeclaration.trim(), margin, y, textWidth);
		y += 16;
	}

	const footerTop = Math.min(Math.max(y, pageHeight - 56), pageHeight - 52);
	doc.setFont('helvetica', 'bold');
	doc.setFontSize(bodySize);
	doc.text(`Date- ${dateText}`, margin, footerTop);
	if (letter.place.trim()) doc.text(`Place- ${letter.place.trim()}`, margin, footerTop + line);

	const signLines = letter.undertakingSignatory
		.split('\n')
		.map((row) => row.trim())
		.filter(Boolean)
		.map((text) => ({ text, bold: true, fontSize: bodySize }));
	drawPdfSignatureBlock(doc, {
		x: pageWidth - margin,
		y: footerTop - 2,
		align: 'right',
		signature,
		maxWidth: 95,
		maxHeight: 36,
		lines: signLines,
	});

	return finishPdf(doc, `cover-letter-${details.month}.pdf`, action);
}
