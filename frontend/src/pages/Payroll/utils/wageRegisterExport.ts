import type { WageRegisterResponse, WageRegisterRow } from '../../../services/attendanceService';
import { createWorkbook, downloadWorkbook } from '../../../utils/excelOutput';
import { finishPdfBlob, rotateLandscapeToPortraitA4, type PdfAction } from '../../../utils/pdfOutput';

export function formatRegisterNumber(value: number, decimals: 'auto' | 0 | 2 = 'auto') {
	if (decimals === 0) return String(Math.round(value));
	if (decimals === 2) return value.toFixed(2);
	return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function formatRate(value: number) {
	return String(Number(value.toFixed(2)));
}

type RegisterColumn = {
	title: string;
	letter: string;
	/** Excel column width and number formats for employee rows and the total row. */
	width: number;
	format: string;
	totalFormat: string;
	text: (row: WageRegisterRow) => string;
	value: (row: WageRegisterRow) => string | number;
	totalText: string;
	totalValue: string | number;
};

/** FORM XVII columns; the two overtime columns appear only when someone on the register has overtime. */
function registerColumns(register: WageRegisterResponse): RegisterColumn[] {
	const { bonusRate, epfRate, esiRate } = register.rates;
	const { totals } = register;
	const amount = (field: 'wages' | 'bonus' | 'totalWages' | 'epf' | 'esi' | 'grossPayment' | 'dailyWage', decimals: 'auto' | 0 | 2, totalDecimals: 'auto' | 0) => ({
		text: (row: WageRegisterRow) => formatRegisterNumber(row[field], decimals),
		value: (row: WageRegisterRow) => row[field],
		totalText: field === 'dailyWage' ? '' : formatRegisterNumber(totals[field], totalDecimals),
		totalValue: field === 'dailyWage' ? '' : totals[field],
	});
	const columns: RegisterColumn[] = [
		{ title: 'S.no.', letter: 'A', width: 7, format: '0', totalFormat: '@', text: (row) => String(row.serial), value: (row) => row.serial, totalText: '', totalValue: '' },
		{ title: 'Name of Employees', letter: 'B', width: 32, format: '@', totalFormat: '@', text: registerEmployeeName, value: registerEmployeeName, totalText: 'TOTAL', totalValue: 'TOTAL' },
		{ title: 'POST', letter: 'C', width: 14, format: '@', totalFormat: '@', text: (row) => row.post, value: (row) => row.post, totalText: '', totalValue: '' },
		{
			title: 'WORKING DAYS', letter: 'D', width: 10, format: '0', totalFormat: '0',
			text: (row) => String(row.workingDays), value: (row) => row.workingDays, totalText: String(totals.workingDays), totalValue: totals.workingDays,
		},
		{ title: 'WAGES (BASIC +DA)', letter: 'E', width: 12, format: 'General', totalFormat: '@', ...amount('dailyWage', 'auto', 'auto') },
		{ title: 'WAGES', letter: 'F', width: 11, format: 'General', totalFormat: 'General', ...amount('wages', 'auto', 'auto') },
	];
	if (totals.overtimeHours) {
		columns.push(
			{
				title: 'O.T. HOURS', letter: 'G', width: 9, format: 'General', totalFormat: 'General',
				text: (row) => (row.overtimeHours ? formatRegisterNumber(row.overtimeHours) : ''),
				value: (row) => row.overtimeHours || '',
				totalText: formatRegisterNumber(totals.overtimeHours),
				totalValue: totals.overtimeHours,
			},
			{
				title: 'O.T. WAGES', letter: 'G1', width: 11, format: '0.00', totalFormat: '0.00',
				text: (row) => (row.overtimeWages ? formatRegisterNumber(row.overtimeWages, 2) : ''),
				value: (row) => row.overtimeWages || '',
				totalText: formatRegisterNumber(totals.overtimeWages ?? 0, 2),
				totalValue: totals.overtimeWages ?? 0,
			},
		);
	}
	columns.push(
		{ title: `BONUS@${formatRate(bonusRate)}%`, letter: 'H', width: 13, format: '0.00', totalFormat: '0', ...amount('bonus', 2, 0) },
	);
	if (totals.washingAllowance) {
		columns.push({
			title: 'WASHING ALLOWANCE',
			letter: 'I',
			width: 13,
			format: '0.00',
			totalFormat: '0.00',
			text: (row) => (row.washingAllowance ? formatRegisterNumber(row.washingAllowance, 2) : ''),
			value: (row) => (row.washingAllowance ? row.washingAllowance : ''),
			totalText: formatRegisterNumber(totals.washingAllowance, 2),
			totalValue: totals.washingAllowance,
		});
	}
	columns.push(
		{ title: 'TOTAL WAGES', letter: 'J', width: 13, format: '0.00', totalFormat: '0', ...amount('totalWages', 2, 0) },
		{ title: `DEDUCTION EPF${formatRate(epfRate)}%`, letter: 'K', width: 13, format: '0', totalFormat: '0', ...amount('epf', 0, 0) },
		{ title: `DEDUCTION ESI@${formatRate(esiRate)}%`, letter: 'L', width: 13, format: '0', totalFormat: '0', ...amount('esi', 0, 0) },
		{ title: 'GROSS PAYMENT IN RS.', letter: 'N', width: 14, format: '0', totalFormat: '0', ...amount('grossPayment', 0, 0) },
	);
	return columns;
}

export function registerEmployeeName(row: WageRegisterRow) {
	const name = row.employeeName.toUpperCase();
	return row.showParentName ? `${name}\nS/O. ${row.parentName.toUpperCase()}` : name;
}

export function registerContractLine(register: WageRegisterResponse) {
	const { workName, address } = register.header;
	return [workName, address].filter(Boolean).join(' at ');
}

export function registerPoLine(register: WageRegisterResponse) {
	const poNumber = register.header.opNumber.trim();
	return poNumber ? `PO No.- ${poNumber}` : '';
}

export type SignatureImage = { dataUrl: string; format: 'png' | 'jpeg'; width: number; height: number };

type PdfDoc = InstanceType<typeof import('jspdf').jsPDF>;

function readAsDataUrl(blob: Blob) {
	return new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
}

function imageSize(dataUrl: string) {
	return new Promise<{ width: number; height: number } | null>((resolve) => {
		const image = new Image();
		image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
		image.onerror = () => resolve(null);
		image.src = dataUrl;
	});
}

function signatureFormatFrom(type: string, url: string): 'png' | 'jpeg' | null {
	const mime = String(type || '').toLowerCase();
	if (mime === 'image/png') return 'png';
	if (mime === 'image/jpeg' || mime === 'image/jpg') return 'jpeg';
	const extension = /\.([a-z0-9]+)(?:\?|#|$)/i.exec(url)?.[1]?.toLowerCase();
	if (extension === 'png') return 'png';
	if (extension === 'jpg' || extension === 'jpeg') return 'jpeg';
	return null;
}

/** Downloads the Cloudinary e-sign so it can be embedded; the export still works without it. */
export async function loadSignatureImage(url: string): Promise<SignatureImage | null> {
	if (!url) return null;
	try {
		const response = await fetch(url);
		if (!response.ok) return null;
		const blob = await response.blob();
		const format = signatureFormatFrom(blob.type, url);
		if (!format) return null;
		const dataUrl = await readAsDataUrl(blob);
		const size = await imageSize(dataUrl);
		return size ? { dataUrl, format, ...size } : null;
	} catch {
		return null;
	}
}

export function fitInto(size: { width: number; height: number }, maxWidth: number, maxHeight: number) {
	const scale = Math.min(maxWidth / size.width, maxHeight / size.height);
	return { width: size.width * scale, height: size.height * scale };
}

/**
 * Draws e-sign + caption on the same anchor edge so a wide stamp cannot
 * drift left/right away from "For:- …" / "Proprietor" text.
 */
export function drawPdfSignatureBlock(
	doc: PdfDoc,
	options: {
		x: number;
		y: number;
		align: 'left' | 'center' | 'right';
		signature: SignatureImage | null;
		lines: Array<{ text: string; bold?: boolean; fontSize?: number }>;
		maxWidth?: number;
		maxHeight?: number;
	},
): number {
	const maxWidth = options.maxWidth ?? 110;
	const maxHeight = options.maxHeight ?? 42;
	const lines = options.lines.filter((line) => line.text.trim());
	const fitted = options.signature ? fitInto(options.signature, maxWidth, maxHeight) : null;

	let y = options.y;
	if (fitted && options.signature) {
		// Pin the stamp to the same edge as the caption (right invoice block = right edges meet).
		const imageX = options.align === 'left'
			? options.x
			: options.align === 'right'
				? options.x - fitted.width
				: options.x - fitted.width / 2;
		doc.addImage(options.signature.dataUrl, options.signature.format.toUpperCase(), imageX, y, fitted.width, fitted.height);
		y += fitted.height + 4;
	}

	for (const line of lines) {
		doc.setFont('helvetica', line.bold ? 'bold' : 'normal');
		doc.setFontSize(line.fontSize ?? 9.5);
		doc.text(line.text, options.x, y, { align: options.align });
		y += (line.fontSize ?? 9.5) * 0.42 + 2.5;
	}
	return y;
}

function hasSignatureBlock(register: WageRegisterResponse) {
	const { signatoryCompany, signatoryTitle, signatureImage } = register.header;
	return Boolean(signatoryCompany?.trim() || signatoryTitle?.trim() || signatureImage);
}

function fileName(register: WageRegisterResponse, extension: string) {
	const site = (register.header.workName || 'location').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
	return `wage-register-${site}-${register.month}.${extension}`;
}

/** FORM XVII keeps the same columns and stamp; rows are packed so 13 employees share a page with the signature. */
const WAGE_ROWS_PER_PAGE = 13;
const WAGE_PAGE_MARGIN = 12;
const WAGE_PAGE_BOTTOM = 8;
const WAGE_SIGNATURE_WIDTH = 110;
const WAGE_SIGNATURE_HEIGHT = 42;

type SignatureLine = { text: string; bold?: boolean; fontSize?: number };
type AutoTableFn = typeof import('jspdf-autotable').default;

function wageSignatureLines(register: WageRegisterResponse): SignatureLine[] {
	const { signatoryCompany, signatoryTitle } = register.header;
	return [
		...(signatoryCompany?.trim() ? [{ text: signatoryCompany.trim(), bold: true, fontSize: 9.5 }] : []),
		...(signatoryTitle?.trim() ? [{ text: signatoryTitle.trim(), fontSize: 9 }] : []),
	];
}

function wageSignatureBlockHeight(signature: SignatureImage | null, lines: SignatureLine[]) {
	const fitted = signature ? fitInto(signature, WAGE_SIGNATURE_WIDTH, WAGE_SIGNATURE_HEIGHT) : null;
	let height = fitted ? fitted.height + 4 : 0;
	for (const line of lines) height += (line.fontSize ?? 9.5) * 0.42 + 2.5;
	return height;
}

function drawWageRegisterHeader(doc: PdfDoc, register: WageRegisterResponse) {
	const pageWidth = doc.internal.pageSize.getWidth();
	const center = pageWidth / 2;
	let y = 12;

	const underlined = (text: string, x: number, top: number, size: number) => {
		doc.setFont('helvetica', 'bold');
		doc.setFontSize(size);
		doc.text(text, x, top, { align: 'center' });
		const width = doc.getTextWidth(text);
		doc.setLineWidth(0.3);
		doc.line(x - width / 2, top + 1, x + width / 2, top + 1);
	};

	underlined(register.header.title, center, y, 15);
	y += 5.5;
	if (register.header.formTitle) {
		doc.setFont('helvetica', 'bold');
		doc.setFontSize(11);
		doc.text(register.header.formTitle, center, y, { align: 'center' });
		y += 5.5;
	}
	const contractLine = registerContractLine(register);
	if (contractLine) {
		const lines = doc.splitTextToSize(contractLine, pageWidth - WAGE_PAGE_MARGIN * 2 - 40) as string[];
		lines.forEach((line) => {
			underlined(line, center, y, 10);
			y += 4.6;
		});
	}
	y += 0.6;
	doc.setFont('helvetica', 'bold');
	doc.setFontSize(9.5);
	doc.text(`Name of Contractor :- ${register.header.contractorName}`, WAGE_PAGE_MARGIN, y);
	doc.text(`Period- ${register.periodLabel}`, pageWidth - WAGE_PAGE_MARGIN, y, { align: 'right' });
	y += 4.6;
	const poLine = registerPoLine(register);
	if (poLine) {
		doc.text(poLine, WAGE_PAGE_MARGIN, y);
		y += 2.6;
	}
	return y;
}

function drawWageRegisterTable(
	doc: PdfDoc,
	autoTable: AutoTableFn,
	register: WageRegisterResponse,
	rows: WageRegisterRow[],
	startY: number,
	withTotals: boolean,
) {
	const columns = registerColumns(register);
	autoTable(doc, {
		startY: startY + 1,
		margin: { left: WAGE_PAGE_MARGIN, right: WAGE_PAGE_MARGIN, bottom: WAGE_PAGE_BOTTOM },
		theme: 'grid',
		head: [
			columns.map((column) => column.title),
			columns.map((column) => column.letter),
		],
		body: rows.map((row) => columns.map((column) => column.text(row))),
		foot: withTotals ? [columns.map((column) => column.totalText)] : undefined,
		showFoot: withTotals ? 'lastPage' : false,
		styles: { font: 'helvetica', fontSize: 8.5, cellPadding: 1.05, textColor: 20, lineColor: 20, lineWidth: 0.2, valign: 'middle' },
		headStyles: { fillColor: [255, 255, 255], textColor: 20, fontStyle: 'bold', halign: 'center', fontSize: 7.5 },
		footStyles: { fillColor: [255, 255, 255], textColor: 20, fontStyle: 'bold', halign: 'center' },
		columnStyles: Object.fromEntries(columns.map((_, index) => [
			index,
			index === 0 ? { halign: 'center' as const, cellWidth: 12 } : index === 1 ? { cellWidth: 52 } : index === 2 ? { halign: 'center' as const, cellWidth: 26 } : { halign: 'center' as const },
		])),
	});
	return (doc as PdfDoc & { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? startY;
}

function wageNoteHeight(doc: PdfDoc, register: WageRegisterResponse) {
	if (!register.header.note) return 0;
	const pageWidth = doc.internal.pageSize.getWidth();
	doc.setFont('helvetica', 'normal');
	doc.setFontSize(9);
	const noteLines = doc.splitTextToSize(`Note:-${register.header.note}`, pageWidth - WAGE_PAGE_MARGIN * 2) as string[];
	return noteLines.length * 4;
}

function wagePageFits(
	JsPdf: typeof import('jspdf').jsPDF,
	autoTable: AutoTableFn,
	register: WageRegisterResponse,
	rows: WageRegisterRow[],
	withClosing: boolean,
	blockHeight: number,
) {
	const doc = new JsPdf({ orientation: 'landscape', unit: 'mm', format: 'a4' });
	const startY = drawWageRegisterHeader(doc, register);
	const finalY = drawWageRegisterTable(doc, autoTable, register, rows, startY, withClosing);
	if (doc.getNumberOfPages() !== 1) return false;
	let cursor = finalY + 4;
	if (withClosing) {
		cursor += wageNoteHeight(doc, register);
		if (blockHeight) cursor += 1 + blockHeight;
	}
	return cursor <= doc.internal.pageSize.getHeight() - WAGE_PAGE_BOTTOM;
}

/** Up to 13 employees per page. The last page keeps the total, note and stamp with those employees. */
function splitWageRegisterPages(
	JsPdf: typeof import('jspdf').jsPDF,
	autoTable: AutoTableFn,
	register: WageRegisterResponse,
	blockHeight: number,
) {
	const pages: WageRegisterRow[][] = [];
	let rest = register.rows;
	while (rest.length) {
		const closingFits = rest.length <= WAGE_ROWS_PER_PAGE
			&& wagePageFits(JsPdf, autoTable, register, rest, true, blockHeight);
		if (closingFits) {
			pages.push(rest);
			break;
		}
		let take = Math.min(WAGE_ROWS_PER_PAGE, Math.max(1, rest.length - 1));
		while (take > 1 && !wagePageFits(JsPdf, autoTable, register, rest.slice(0, take), false, 0)) take -= 1;
		pages.push(rest.slice(0, take));
		rest = rest.slice(take);
	}
	return pages.length ? pages : [[]];
}

export async function exportWageRegisterPdf(register: WageRegisterResponse, action: PdfAction = 'download') {
	const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
	const signature = hasSignatureBlock(register) ? await loadSignatureImage(register.header.signatureImage) : null;
	const signatureLines = hasSignatureBlock(register) ? wageSignatureLines(register) : [];
	const blockHeight = signatureLines.length || signature ? wageSignatureBlockHeight(signature, signatureLines) : 0;
	const pages = splitWageRegisterPages(jsPDF, autoTable, register, blockHeight);
	const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

	pages.forEach((rows, index) => {
		if (index > 0) doc.addPage();
		const startY = drawWageRegisterHeader(doc, register);
		const lastPage = index === pages.length - 1;
		const finalY = drawWageRegisterTable(doc, autoTable, register, rows, startY, lastPage);
		if (!lastPage) return;

		const pageWidth = doc.internal.pageSize.getWidth();
		let cursor = finalY + 4;
		if (register.header.note) {
			doc.setFont('helvetica', 'normal');
			doc.setFontSize(9);
			const noteLines = doc.splitTextToSize(`Note:-${register.header.note}`, pageWidth - WAGE_PAGE_MARGIN * 2) as string[];
			doc.text(noteLines, WAGE_PAGE_MARGIN, cursor);
			cursor += noteLines.length * 4;
		}
		if (!blockHeight) return;
		drawPdfSignatureBlock(doc, {
			x: WAGE_PAGE_MARGIN,
			y: cursor + 1,
			align: 'left',
			signature,
			maxWidth: WAGE_SIGNATURE_WIDTH,
			maxHeight: WAGE_SIGNATURE_HEIGHT,
			lines: signatureLines,
		});
	});

	const portrait = await rotateLandscapeToPortraitA4(doc.output('blob'));
	return finishPdfBlob(portrait, fileName(register, 'pdf'), action);
}

export async function exportWageRegisterExcel(register: WageRegisterResponse) {
	const columns = registerColumns(register);
	const lastColumn = columns.length;
	const workbook = await createWorkbook();
	workbook.creator = register.header.contractorName;
	const sheet = workbook.addWorksheet('FORM XVII', {
		pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } },
	});
	sheet.columns = columns.map(({ width }) => ({ width }));

	const font = (size: number, extra: Partial<import('exceljs').Font> = {}) => ({ name: 'Times New Roman', size, ...extra });
	const thin = { style: 'thin' as const, color: { argb: 'FF1A1A1A' } };
	const border = { top: thin, left: thin, bottom: thin, right: thin };

	const banner = (text: string, size: number, options: { underline?: boolean; align?: 'left' | 'center' | 'right'; from?: number; to?: number } = {}) => {
		const row = sheet.addRow([]);
		const from = options.from ?? 1;
		const to = options.to ?? lastColumn;
		sheet.mergeCells(row.number, from, row.number, to);
		const cell = row.getCell(from);
		cell.value = text;
		cell.font = font(size, { bold: true, underline: options.underline });
		cell.alignment = { horizontal: options.align ?? 'center', vertical: 'middle', wrapText: true };
		return row;
	};

	banner(register.header.title, 16, { underline: true }).height = 24;
	if (register.header.formTitle) banner(register.header.formTitle, 12);
	const contractLine = registerContractLine(register);
	if (contractLine) banner(contractLine, 11, { underline: true }).height = 20;

	const infoRow = sheet.addRow([]);
	sheet.mergeCells(infoRow.number, 1, infoRow.number, lastColumn - 3);
	sheet.mergeCells(infoRow.number, lastColumn - 2, infoRow.number, lastColumn);
	Object.assign(infoRow.getCell(1), {
		value: `Name of Contractor :- ${register.header.contractorName}`,
		font: font(11, { bold: true }),
		alignment: { horizontal: 'left', vertical: 'middle' },
	});
	Object.assign(infoRow.getCell(lastColumn - 2), {
		value: `Period- ${register.periodLabel}`,
		font: font(11, { bold: true }),
		alignment: { horizontal: 'right', vertical: 'middle' },
	});
	const poLine = registerPoLine(register);
	if (poLine) banner(poLine, 11, { align: 'left' });

	const headingRow = sheet.addRow(columns.map((column) => column.title));
	headingRow.height = 34;
	const letterRow = sheet.addRow(columns.map((column) => column.letter));
	[headingRow, letterRow].forEach((row) => row.eachCell((cell) => {
		cell.font = font(row === headingRow ? 9.5 : 10, { bold: true });
		cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
		cell.border = border;
	}));

	register.rows.forEach((item) => {
		const row = sheet.addRow(columns.map((column) => column.value(item)));
		row.height = item.showParentName ? 30 : 18;
		row.eachCell({ includeEmpty: true }, (cell, column) => {
			cell.font = font(10.5);
			cell.border = border;
			cell.numFmt = columns[column - 1]?.format ?? 'General';
			cell.alignment = { horizontal: column === 2 ? 'left' : 'center', vertical: 'middle', wrapText: column === 2 };
		});
	});

	const totalRow = sheet.addRow(columns.map((column) => column.totalValue));
	totalRow.height = 20;
	totalRow.eachCell({ includeEmpty: true }, (cell, column) => {
		cell.font = font(10.5, { bold: true });
		cell.border = border;
		cell.numFmt = columns[column - 1]?.totalFormat ?? 'General';
		cell.alignment = { horizontal: 'center', vertical: 'middle' };
	});

	if (register.header.note) {
		sheet.addRow([]);
		const noteRow = banner(`Note:-${register.header.note}`, 10, { align: 'left' });
		noteRow.getCell(1).font = font(10);
	}

	if (hasSignatureBlock(register)) {
		const { signatoryCompany, signatoryTitle, signatureImage } = register.header;
		sheet.addRow([]);
		const signRows = [sheet.addRow([]), sheet.addRow([]), sheet.addRow([])];
		signRows.forEach((row) => { row.height = 20; });
		const signature = await loadSignatureImage(signatureImage);
		if (signature) {
			const fitted = fitInto(signature, 220, 72);
			const imageId = workbook.addImage({ base64: signature.dataUrl, extension: signature.format });
			sheet.addImage(imageId, { tl: { col: 1.15, row: signRows[0].number - 1 + 0.1 }, ext: fitted, editAs: 'oneCell' });
		}
		const signLine = (text: string, bold: boolean) => {
			const row = sheet.addRow([]);
			sheet.mergeCells(row.number, 2, row.number, 3);
			const cell = row.getCell(2);
			cell.value = text;
			cell.font = font(11, { bold });
			cell.alignment = { horizontal: 'center', vertical: 'middle' };
		};
		if (signatoryCompany?.trim()) signLine(signatoryCompany.trim(), true);
		if (signatoryTitle?.trim()) signLine(signatoryTitle.trim(), false);
	}

	sheet.pageSetup.printTitlesRow = `${headingRow.number}:${letterRow.number}`;

	await downloadWorkbook(workbook, fileName(register, 'xlsx'));
}
