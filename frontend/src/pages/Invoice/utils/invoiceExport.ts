import type { CellInput, RowInput } from 'jspdf-autotable';
import type { InvoiceSettings } from '../../../services/settingsService';
import { createWorkbook, downloadWorkbook } from '../../../utils/excelOutput';
import { finishPdf, type PdfAction } from '../../../utils/pdfOutput';
import { drawPdfSignatureBlock, fitInto, loadSignatureImage } from '../../Payroll/utils/wageRegisterExport';
import { headerLines, invoiceFileName, TABLE_HEADINGS, tableRows, type InvoiceDocument } from './invoiceDocument';

function letterheadAddressLines(settings: InvoiceSettings) {
	const phone = (settings.phone || '').trim();
	const lines = (settings.registeredAddress || '').split('\n').map((line) => line.trim()).filter(Boolean);
	return lines.map((line, index) => {
		let text = index === 0 ? `Registered address:-${line}` : line;
		if (index === lines.length - 1 && phone) text += ` Mob-${phone}`;
		return text;
	});
}

type JsPdfDoc = InstanceType<typeof import('jspdf').jsPDF> & { lastAutoTable?: { finalY: number } };

/** Draw the full invoice once at a given density scale; returns whether it stayed on one A4 page. */
async function drawInvoicePdfPage(
	doc: JsPdfDoc,
	invoice: InvoiceDocument,
	autoTable: typeof import('jspdf-autotable').default,
	scale: number,
	signature: Awaited<ReturnType<typeof loadSignatureImage>>,
) {
	const pageWidth = doc.internal.pageSize.getWidth();
	const pageHeight = doc.internal.pageSize.getHeight();
	const margin = Math.max(10, 18 * scale);
	const center = pageWidth / 2;
	const textWidth = pageWidth - margin * 2;
	const header = headerLines(invoice);
	const { rows, summary, words } = tableRows(invoice);
	const { settings } = invoice;
	const lineGap = Math.max(3.4, 4.6 * scale);
	const tableFont = Math.max(6.2, 8.5 * scale);
	const tablePad = Math.max(0.55, 1.4 * scale);
	let y = Math.max(10, 16 * scale);

	const companyName = (settings.companyName || '').trim();
	const phone = (settings.phone || '').trim();
	const email = (settings.email || '').trim();
	if (companyName) {
		doc.setFont('helvetica', 'bold');
		const nameSize = Math.min(16 * scale, (16 * scale * textWidth) / Math.max(doc.getTextWidth(companyName) || 1, 1));
		doc.setFontSize(Math.max(10, nameSize));
		doc.text(companyName, center, y, { align: 'center' });
		y += Math.max(4.5, 6 * scale);
	}
	doc.setFont('helvetica', 'normal');
	doc.setFontSize(Math.max(7.2, 9.5 * scale));
	const addressLines = letterheadAddressLines(settings);
	addressLines.forEach((line) => {
		const wrapped = doc.splitTextToSize(line, textWidth) as string[];
		doc.text(wrapped, center, y, { align: 'center' });
		y += wrapped.length * lineGap;
	});
	if (addressLines.length === 0 && phone) {
		doc.text(`Mob-${phone}`, center, y, { align: 'center' });
		y += lineGap;
	}
	if (email) {
		doc.setFontSize(Math.max(7.5, 10 * scale));
		doc.text(`Mail to:- ${email}`, center, y + 0.3, { align: 'center' });
		y += Math.max(3.8, 5 * scale);
	}
	doc.setLineWidth(0.6);
	doc.line(margin - 2, y, pageWidth - margin + 2, y);
	doc.setLineWidth(0.2);
	doc.line(margin - 2, y + 1, pageWidth - margin + 2, y + 1);
	y += Math.max(5, 8 * scale);

	const underlined = (value: string, size: number) => {
		doc.setFont('helvetica', 'bold');
		doc.setFontSize(Math.max(7.5, size * scale));
		doc.text(value, center, y, { align: 'center' });
		const width = doc.getTextWidth(value);
		doc.setLineWidth(0.3);
		doc.line(center - width / 2, y + 1, center + width / 2, y + 1);
	};
	const leftLine = (value: string, size = 9.5) => {
		if (!value) return;
		doc.setFont('helvetica', 'bold');
		doc.setFontSize(Math.max(7.2, size * scale));
		const lines = doc.splitTextToSize(value, pageWidth - margin * 2) as string[];
		doc.text(lines, margin, y);
		y += lines.length * lineGap + Math.max(1.5, 3 * scale);
	};

	underlined(header.title, 12);
	y += Math.max(5, 8 * scale);
	underlined(header.invoiceLine, 9.5);
	y += Math.max(5.5, 9 * scale);
	leftLine(header.party);
	y += Math.max(1, 2 * scale);
	leftLine(header.work);
	leftLine(header.loa, 10.5);
	leftLine(header.period, 10.5);

	const bodyRows: RowInput[] = rows.map((row) => {
		const style = row.isBold ? { fontStyle: 'bold' as const } : {};
		return [
			{ content: row.serial, styles: style },
			{ content: row.description, styles: style },
			{ content: row.unit, styles: style },
			{ content: row.qty, styles: style },
			{ content: row.rate, styles: style },
			{ content: row.amount, styles: style },
		];
	});
	summary.forEach((line, index) => {
		const cells: CellInput[] = [];
		if (index === 0) {
			cells.push({
				content: words,
				colSpan: 2,
				rowSpan: summary.length,
				styles: { valign: 'middle', fontStyle: 'bold', fontSize: Math.max(6.5, 9 * scale) },
			});
		}
		cells.push({ content: line.label, colSpan: 3, styles: { halign: 'center', fontStyle: line.isFinal ? 'bold' : 'normal' } });
		cells.push({ content: line.amount, styles: { halign: 'right', fontStyle: 'bold' } });
		bodyRows.push(cells);
	});

	// Keep e-sign on the same page — shrink reserve when the table is dense.
	const signatureBottomReserve = Math.max(28, 52 * scale);
	autoTable(doc, {
		startY: y,
		margin: { left: margin, right: margin, bottom: margin + signatureBottomReserve },
		theme: 'grid',
		head: [TABLE_HEADINGS],
		body: bodyRows,
		styles: {
			font: 'helvetica',
			fontSize: tableFont,
			cellPadding: tablePad,
			textColor: 20,
			lineColor: 20,
			lineWidth: 0.25,
			valign: 'middle',
			overflow: 'linebreak',
		},
		headStyles: { fillColor: [255, 255, 255], textColor: 20, fontStyle: 'normal', halign: 'center' },
		columnStyles: {
			0: { halign: 'center', cellWidth: 13 },
			1: { cellWidth: 72 },
			2: { halign: 'center', cellWidth: 18 },
			3: { halign: 'center', cellWidth: 18 },
			4: { halign: 'center', cellWidth: 24 },
			5: { halign: 'right', cellWidth: 29 },
		},
		// Never spill the breakup table onto page 2 — denser scale handles overflow.
		pageBreak: 'avoid',
		rowPageBreak: 'avoid',
	});

	y = (doc.lastAutoTable?.finalY ?? y) + Math.max(3, 6 * scale);
	const right = pageWidth - margin;
	const { signatoryCompany, signatoryTitle } = settings;
	const companyLine = signatoryCompany?.trim() || '';
	const titleLine = signatoryTitle?.trim() || '';
	const textReserve = (companyLine ? 5 * scale : 0) + (titleLine ? 8 * scale : 0) + 4;
	let maxWidth = Math.max(70, 110 * scale);
	let maxHeight = Math.max(18, 42 * scale);
	const available = pageHeight - margin - y;

	if (signature && textReserve + maxHeight + 4 > available && available > 18) {
		const forImage = Math.max(14, available - textReserve - 4);
		maxHeight = Math.min(maxHeight, forImage);
		maxWidth = Math.min(maxWidth, forImage * 2.8);
	}

	let signY = y + 1;
	if (companyLine) {
		doc.setFont('helvetica', 'bold');
		doc.setFontSize(Math.max(7, 9 * scale));
		doc.text(companyLine, right, signY, { align: 'right' });
		signY += Math.max(3.5, 5 * scale);
	}
	const signBottom = drawPdfSignatureBlock(doc, {
		x: right,
		y: signY,
		align: 'right',
		signature,
		maxWidth,
		maxHeight,
		lines: titleLine ? [{ text: titleLine, fontSize: Math.max(7, 9 * scale) }] : [],
	});
	const employeeId = (invoice.locationEmployeeId || '').trim();
	if (employeeId) {
		doc.setFont('helvetica', 'bold');
		doc.setFontSize(Math.max(7.5, 9.5 * scale));
		doc.text(`Employee ID: ${employeeId}`, margin, y + Math.max(2, 3 * scale));
	}
	if (invoice.billToNote) {
		doc.setFont('helvetica', 'bold');
		doc.setFontSize(Math.max(7.5, 10 * scale));
		const noteY = Math.min(signBottom, y + Math.max(16, 24 * scale));
		doc.text(invoice.billToNote, margin, employeeId ? Math.max(noteY, y + Math.max(8, 10 * scale)) : noteY);
	}

	return doc.getNumberOfPages() <= 1;
}

export async function exportInvoicePdf(invoice: InvoiceDocument, action: PdfAction = 'download') {
	const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
	const signature = await loadSignatureImage(invoice.settings.signatureImage);
	const { rows, summary } = tableRows(invoice);

	// Dense invoices (many breakup lines) shrink until the whole bill fits on one A4 page.
	const rowHint = rows.length + summary.length;
	let scale = rowHint > 18 ? 0.92 : rowHint > 14 ? 0.96 : 1;
	let doc: JsPdfDoc | null = null;

	for (let attempt = 0; attempt < 8; attempt += 1) {
		doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' }) as JsPdfDoc;
		const fits = await drawInvoicePdfPage(doc, invoice, autoTable, scale, signature);
		if (fits) break;
		scale *= 0.9;
		if (scale < 0.62) break;
	}

	return finishPdf(doc!, invoiceFileName(invoice, 'pdf'), action);
}

export async function exportInvoiceExcel(invoice: InvoiceDocument) {
	const workbook = await createWorkbook();
	workbook.creator = invoice.settings.signatoryCompany || 'Invoice';
	const sheet = workbook.addWorksheet('Invoice breakup', {
		pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true, margins: { left: 0.6, right: 0.6, top: 0.7, bottom: 0.6, header: 0.3, footer: 0.3 } },
	});
	sheet.columns = [7, 50, 10, 10, 12, 15].map((width) => ({ width }));
	const lastColumn = 6;
	const header = headerLines(invoice);
	const { rows, summary, words } = tableRows(invoice);
	const font = (size: number, extra: Partial<import('exceljs').Font> = {}) => ({ name: 'Arial', size, ...extra });
	const thin = { style: 'thin' as const, color: { argb: 'FF1A1A1A' } };
	const border = { top: thin, left: thin, bottom: thin, right: thin };

	const line = (value: string, size: number, options: { bold?: boolean; underline?: boolean; align?: 'left' | 'center' } = {}) => {
		const row = sheet.addRow([]);
		sheet.mergeCells(row.number, 1, row.number, lastColumn);
		const cell = row.getCell(1);
		cell.value = value;
		cell.font = font(size, { bold: options.bold ?? true, underline: options.underline });
		cell.alignment = { horizontal: options.align ?? 'left', vertical: 'middle', wrapText: true };
		row.height = Math.max(18, Math.ceil(value.length / 90) * 15);
		return row;
	};

	const letterhead = invoice.settings;
	const excelAddress = letterheadAddressLines(letterhead);
	const excelCompany = (letterhead.companyName || '').trim();
	const excelPhone = (letterhead.phone || '').trim();
	const excelEmail = (letterhead.email || '').trim();
	if (excelCompany) {
		line(excelCompany, 16, { bold: true, align: 'center' }).height = 26;
	}
	excelAddress.forEach((text) => line(text, 10, { bold: false, align: 'center' }));
	if (!excelAddress.length && excelPhone) {
		line(`Mob-${excelPhone}`, 10, { bold: false, align: 'center' });
	}
	if (excelEmail) {
		line(`Mail to:- ${excelEmail}`, 10, { bold: false, align: 'center' });
	}
	const ruleRow = sheet.addRow([]);
	sheet.mergeCells(ruleRow.number, 1, ruleRow.number, lastColumn);
	ruleRow.getCell(1).border = { bottom: { style: 'double', color: { argb: 'FF1A1A1A' } } };
	ruleRow.height = 8;

	line(header.title, 13, { underline: true, align: 'center' });
	sheet.addRow([]);
	line(header.invoiceLine, 10, { underline: true, align: 'center' });
	sheet.addRow([]);
	line(header.party, 10);
	sheet.addRow([]);
	line(header.work, 10);
	if (header.loa) line(header.loa, 11);
	line(header.period, 11);

	const headRow = sheet.addRow(TABLE_HEADINGS);
	headRow.eachCell((cell) => {
		cell.font = font(9);
		cell.border = border;
		cell.alignment = { horizontal: 'center', vertical: 'middle' };
	});

	rows.forEach((item) => {
		const row = sheet.addRow([
			item.serial,
			item.description,
			item.unit,
			item.qty === '' ? '' : Number(item.qty),
			item.rate === '' ? '' : Number(item.rate),
			Number(item.amount),
		]);
		row.height = Math.max(18, item.description.split('\n').reduce((count, part) => count + Math.max(1, Math.ceil(part.length / 52)), 0) * 13);
		row.eachCell({ includeEmpty: true }, (cell, column) => {
			cell.font = font(9, { bold: item.isBold });
			cell.border = border;
			cell.alignment = { horizontal: column === 2 ? 'left' : column === 6 ? 'right' : 'center', vertical: 'middle', wrapText: column === 2 };
			if (column === 4 && item.qty !== '') cell.numFmt = item.qty.includes('.') ? `0.${'0'.repeat(item.qty.split('.')[1].length)}` : '0';
			// Rates 3 dp; amounts / totals in paise (2 dp) like the printed Magarwada bill.
			if (column === 5) cell.numFmt = '0.000';
			if (column === 6) cell.numFmt = '0.00';
		});
	});

	const firstSummary = sheet.rowCount + 1;
	summary.forEach((item) => {
		const row = sheet.addRow(['', '', item.label, '', '', Number(item.amount)]);
		row.height = 20;
		sheet.mergeCells(row.number, 3, row.number, 5);
		[3, 6].forEach((column) => {
			const cell = row.getCell(column);
			cell.font = font(9, { bold: column === 6 || item.isFinal });
			cell.alignment = { horizontal: column === 6 ? 'right' : 'center', vertical: 'middle' };
			if (column === 6) cell.numFmt = '0.00';
		});
		for (let column = 1; column <= lastColumn; column += 1) row.getCell(column).border = border;
	});
	sheet.mergeCells(firstSummary, 1, firstSummary + summary.length - 1, 2);
	const wordsCell = sheet.getCell(firstSummary, 1);
	wordsCell.value = words;
	wordsCell.font = font(9, { bold: true });
	wordsCell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
	wordsCell.border = border;

	sheet.addRow([]);
	const { signatoryCompany, signatoryTitle, signatureImage } = invoice.settings;
	const companyRow = sheet.addRow([]);
	sheet.mergeCells(companyRow.number, 4, companyRow.number, lastColumn);
	Object.assign(companyRow.getCell(4), { value: signatoryCompany, font: font(9), alignment: { horizontal: 'right' } });
	const signRows = [sheet.addRow([]), sheet.addRow([]), sheet.addRow([]), sheet.addRow([])];
	signRows.forEach((row) => { row.height = 18; });
	const signature = await loadSignatureImage(signatureImage);
	if (signature) {
		const fitted = fitInto(signature, 140, 90);
		const imageId = workbook.addImage({ base64: signature.dataUrl, extension: signature.format });
		sheet.addImage(imageId, { tl: { col: 4.2, row: signRows[0].number - 1 + 0.1 }, ext: fitted, editAs: 'oneCell' });
	}
	const excelEmployeeId = (invoice.locationEmployeeId || '').trim();
	if (excelEmployeeId) {
		Object.assign(signRows[0].getCell(1), { value: `Employee ID: ${excelEmployeeId}`, font: font(9.5, { bold: true }) });
	}
	if (invoice.billToNote) {
		Object.assign(signRows[2].getCell(1), { value: invoice.billToNote, font: font(10, { bold: true }) });
	}
	const titleRow = sheet.addRow([]);
	sheet.mergeCells(titleRow.number, 4, titleRow.number, lastColumn);
	Object.assign(titleRow.getCell(4), { value: signatoryTitle, font: font(9), alignment: { horizontal: 'right' } });

	await downloadWorkbook(workbook, invoiceFileName(invoice, 'xlsx'));
}
