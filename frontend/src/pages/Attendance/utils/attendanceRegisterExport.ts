import type { AttendanceRegister, AttendanceRegisterRow } from '../../../services/attendanceService';
import { addRowsSheet, createWorkbook, downloadWorkbook } from '../../../utils/excelOutput';
import { finishPdfBlob, rotateLandscapeToPortraitA4, type PdfAction } from '../../../utils/pdfOutput';
import { drawPdfSignatureBlock, loadSignatureImage } from '../../Payroll/utils/wageRegisterExport';

const TITLE = 'Register of Attendance';
const SUBTITLE = '(rule 78 (1) (a) (i)) FORM XVI';

function workLine(register: AttendanceRegister) {
  const { workName, name } = register.location;
  return [workName, name].filter(Boolean).join(' at ').toUpperCase();
}

function contractorLine(register: AttendanceRegister) {
  return `Name of Contractor :- ${register.contractor.name}, ${register.contractor.address}`;
}

function loaLine(register: AttendanceRegister) {
  return `PO No :- ${register.location.opNumber || '—'}`;
}

function siteLine(register: AttendanceRegister) {
  return `Site Name :- ${(register.location.address || register.location.name || '—').toUpperCase()}`;
}

function periodLine(register: AttendanceRegister) {
  return `Period :- ${register.periodLabel}`;
}

function parentLine(row: AttendanceRegisterRow) {
  return row.parentName ? `S/O. ${row.parentName.toUpperCase()}` : '';
}

function fileBaseName(register: AttendanceRegister, prefix = 'attendance-register') {
  const slug = (register.location.name || 'location')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return `${prefix}-${slug || 'location'}-${register.month}`;
}

function dayNumbers(register: AttendanceRegister) {
  return Array.from({ length: register.daysInMonth }, (_, index) => index + 1);
}

function dailyPresentTotals(register: AttendanceRegister, days: number[]) {
  return days.map((_, dayIndex) => {
    const total = register.rows.reduce((sum, row) => {
      const mark = row.days[dayIndex];
      return sum + (mark === 'P' ? 1 : mark === 'HD' ? 0.5 : 0);
    }, 0);
    return Number.isInteger(total) ? total : Number(total.toFixed(1));
  });
}

/** `plain` leaves out the statutory form reference, PO number and contractor signature block. */
export type RegisterExportOptions = { filePrefix?: string; plain?: boolean };

export async function exportRegisterPdf(register: AttendanceRegister, action: PdfAction = 'download', { filePrefix, plain = false }: RegisterExportOptions = {}) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);
  const document = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageWidth = document.internal.pageSize.getWidth();
  const pageHeight = document.internal.pageSize.getHeight();
  const margin = 8;
  const days = dayNumbers(register);

  document.setFont('helvetica', 'bold');
  document.setFontSize(14);
  document.text(TITLE, pageWidth / 2, 12, { align: 'center' });
  if (!plain) {
    document.setFont('helvetica', 'normal');
    document.setFontSize(9);
    document.text(SUBTITLE, pageWidth / 2, 17, { align: 'center' });
  }
  document.setFont('helvetica', 'bold');
  document.setFontSize(10);
  const work = workLine(register);
  if (work) {
    document.text(work, pageWidth / 2, 23, { align: 'center' });
    const workWidth = document.getTextWidth(work);
    document.line(pageWidth / 2 - workWidth / 2, 24, pageWidth / 2 + workWidth / 2, 24);
  }
  document.setFontSize(9);
  document.text(contractorLine(register), margin, 30);
  document.text(periodLine(register), pageWidth - margin, 30, { align: 'right' });
  if (!plain) document.text(loaLine(register), margin, 35);
  document.text(siteLine(register), pageWidth - margin, 35, { align: 'right' });

  const fixedWidth = 8 + 44 + 18 + 13;
  const dayWidth = (pageWidth - margin * 2 - fixedWidth) / days.length;
  const columnStyles: Record<number, { cellWidth: number; halign?: 'left' | 'center' }> = {
    0: { cellWidth: 8, halign: 'center' },
    1: { cellWidth: 44, halign: 'left' },
    2: { cellWidth: 18, halign: 'center' },
  };
  days.forEach((_, index) => {
    columnStyles[3 + index] = { cellWidth: dayWidth, halign: 'center' };
  });
  columnStyles[3 + days.length] = { cellWidth: 13, halign: 'center' };

  const dayTotals = dailyPresentTotals(register, days);

  autoTable(document, {
    startY: 39,
    margin: { left: margin, right: margin },
    head: [['S.no', 'Name of Employees', 'category', ...days.map(String), 'TOTAL\nPRESENT']],
    body: [
      ...register.rows.map((row) => [
        String(row.serial),
        [row.name.toUpperCase(), parentLine(row)].filter(Boolean).join('\n'),
        row.skillCategory,
        ...row.days,
        String(row.totalPresent),
      ]),
      [
        {
          content: 'Total Attendance',
          colSpan: 3,
          styles: { halign: 'right', fontStyle: 'bold' },
        },
        ...dayTotals.map((count) => ({
          content: count > 0 ? String(count) : '',
          styles: { fontStyle: 'bold' as const, halign: 'center' as const },
        })),
        { content: String(register.totalMandays), styles: { fontStyle: 'bold', halign: 'center' } },
      ],
    ],
    theme: 'grid',
    styles: {
      fontSize: 6.5,
      cellPadding: 1,
      lineColor: [60, 60, 60],
      lineWidth: 0.15,
      textColor: [20, 20, 20],
      valign: 'middle',
    },
    headStyles: {
      fillColor: [255, 255, 255],
      textColor: [20, 20, 20],
      fontStyle: 'bold',
      halign: 'center',
    },
    columnStyles,
    didParseCell(data) {
      if (data.section !== 'body') return;
      const value = String(data.cell.raw ?? '');
      if (value === 'A') data.cell.styles.textColor = [200, 30, 30];
    },
  });

  const tableEnd = (document as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 60;
  let footerY = tableEnd + 14;
  if (!plain) {
    const signature = await loadSignatureImage(register.contractor.signatureImage || '');
    const blockHeight = signature ? 58 : 16;
    if (footerY + blockHeight > pageHeight - 10) {
      document.addPage();
      footerY = 24;
    }
    drawPdfSignatureBlock(document, {
      x: margin + 4,
      y: footerY,
      align: 'left',
      signature,
      maxWidth: 110,
      maxHeight: 42,
      lines: [
        { text: `FOR:- ${register.contractor.signatory}`, bold: true, fontSize: 9 },
        { text: register.contractor.signatoryTitle || 'MANAGER/PROPRIETOR', fontSize: 8 },
      ],
    });
  }

  const portrait = await rotateLandscapeToPortraitA4(document.output('blob'));
  return finishPdfBlob(portrait, `${fileBaseName(register, filePrefix)}.pdf`, action);
}

export async function exportRegisterExcel(register: AttendanceRegister, { filePrefix, plain = false }: RegisterExportOptions = {}) {
  const workbook = await createWorkbook();
  const days = dayNumbers(register);
  const lastColumn = 3 + days.length;
  const splitColumn = Math.max(4, lastColumn - 12);
  const blankRow = () => Array.from({ length: lastColumn + 1 }, () => '' as string | number);

  function splitRow(left: string, right: string) {
    const row = blankRow();
    row[0] = left;
    row[splitColumn] = right;
    return row;
  }

  function singleRow(text: string) {
    const row = blankRow();
    row[0] = text;
    return row;
  }

  const header = ['S.no', 'Name of Employees', 'category', ...days, 'TOTAL PRESENT'];
  const body = register.rows.map((row) => [
    row.serial,
    [row.name.toUpperCase(), parentLine(row)].filter(Boolean).join(' '),
    row.skillCategory,
    ...row.days,
    row.totalPresent,
  ]);
  const dayTotals = dailyPresentTotals(register, days);
  const totalRow = blankRow();
  totalRow[0] = 'Total Attendance';
  dayTotals.forEach((count, dayIndex) => {
    totalRow[3 + dayIndex] = count > 0 ? count : '';
  });
  totalRow[lastColumn] = register.totalMandays;

  const singleRows = [TITLE, ...(plain ? [] : [SUBTITLE]), workLine(register)].map(singleRow);
  const splitRows = [
    splitRow(contractorLine(register), periodLine(register)),
    splitRow(plain ? '' : loaLine(register), siteLine(register)),
  ];
  const headerIndex = singleRows.length + splitRows.length + 1;
  const totalIndex = headerIndex + 1 + body.length;
  const aoa = [
    ...singleRows,
    ...splitRows,
    blankRow(),
    header,
    ...body,
    totalRow,
    ...(plain ? [] : [
      blankRow(),
      blankRow(),
      singleRow(`FOR:- ${register.contractor.signatory}`),
      singleRow('MANAGER/PROPRIETOR'),
    ]),
  ];

  const sheet = addRowsSheet(workbook, plain ? 'Attendance' : 'Form XVI', aoa, [5, 38, 13, ...days.map(() => 3.5), 9]);
  const merge = (row: number, startColumn: number, endColumn: number) => {
    sheet.mergeCells(row + 1, startColumn + 1, row + 1, endColumn + 1);
  };
  singleRows.forEach((_, index) => merge(index, 0, lastColumn));
  splitRows.forEach((_, offset) => {
    merge(singleRows.length + offset, 0, splitColumn - 1);
    merge(singleRows.length + offset, splitColumn, lastColumn);
  });
  merge(totalIndex, 0, 2);

  await downloadWorkbook(workbook, `${fileBaseName(register, filePrefix)}.xlsx`);
}
