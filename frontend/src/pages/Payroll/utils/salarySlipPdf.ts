import type { PayrollLine } from '../../../services/attendanceService';
import { loadDocumentSettings } from '../../../services/settingsService';
import { finishPdf, type PdfAction } from '../../../utils/pdfOutput';
import { fitInto, loadSignatureImage } from './wageRegisterExport';

/** Percentages, e.g. 8.33 for 8.33%. */
export type SalarySlipRates = {
  bonusRate: number;
  bonusWageCeiling: number;
  washingAllowanceRate: number;
  epfRate: number;
  epfWageCeiling: number;
  esiRate: number;
  esiWageCeiling: number;
  overtimeHoursPerDay: number;
  overtimeRateMultiplier: number;
};

function rateOf(value: string | undefined) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

export type SalarySlip = {
  employeeName: string;
  parentName: string;
  uan: string;
  esicNumber: string;
  designation: string;
  category: string;
  monthYear: string;
  dateOfIssue: string;
  attendance: number;
  dailyRate: number;
  basic: number;
  overtimeHours: number;
  overtime: number;
  bonus: number;
  washingAllowance: number;
  otherAllowances: number;
  totalAddition: number;
  providentFund: number;
  esi: number;
  incomeTax: number;
  otherDeduction: number;
  totalDeduction: number;
  netSalary: number;
  bankName: string;
  bankAccountNumber: string;
  ifscCode: string;
};

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function round2(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function formatSlipNumber(value: number) {
  return String(round2(value));
}

function belowHundred(value: number) {
  if (value < 20) return ONES[value];
  return [TENS[Math.floor(value / 10)], ONES[value % 10].toLowerCase()].filter(Boolean).join(' ');
}

function belowThousand(value: number) {
  const hundreds = Math.floor(value / 100);
  const rest = value % 100;
  return [hundreds ? `${ONES[hundreds]} Hundred` : '', rest ? belowHundred(rest) : ''].filter(Boolean).join(' ');
}

export function rupeesInWords(amount: number) {
  let value = Math.round(amount);
  if (value === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(value / 10000000);
  value %= 10000000;
  const lakh = Math.floor(value / 100000);
  value %= 100000;
  const thousand = Math.floor(value / 1000);
  value %= 1000;
  if (crore) parts.push(`${belowThousand(crore)} Crore`);
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  if (value) parts.push(belowThousand(value));
  return parts.join(' ');
}

export function salaryMonthYear(fromDate: string, toDate: string) {
  const format = (value: string) => {
    const [year, month] = value.split('-').map(Number);
    const name = new Date(Date.UTC(year, month - 1, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
    return `${name.toUpperCase()}-${year}`;
  };
  const from = format(fromDate);
  const to = format(toDate);
  return from === to ? to : `${from} TO ${to}`;
}

export function wagePeriodLabel(fromDate: string, toDate: string) {
  const format = (value: string) => {
    const [year, month] = value.split('-').map(Number);
    if (!year || !month) return value;
    const name = new Date(Date.UTC(year, month - 1, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
    return `${name}-${year}`;
  };
  const from = format(fromDate);
  const to = format(toDate);
  return from === to ? to : `${from} to ${to}`;
}

/** Issue date set to the day the slip is generated/printed (DD-MM-YYYY). */
export function wageIssueDate(date: Date = new Date()) {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  return `${dd}-${mm}-${date.getFullYear()}`;
}

/** Mirrors the wage register (FORM XVII) so a slip and the register show the same figures. */
export function buildSalarySlip(line: PayrollLine, monthYear: string, rates: SalarySlipRates, dateOfIssue = ''): SalarySlip {
  const dailyRate = line.dailySalary > 0 ? line.dailySalary : round2((line.basicPay || 0) + (line.dearnessAllowance || 0));
  const attendance = line.paidDays;
  const basic = round2(dailyRate * attendance);
  const overtimeHours = line.overtimeHours || 0;
  const overtimeRate = round2((dailyRate / (rates.overtimeHoursPerDay || 8)) * rates.overtimeRateMultiplier);
  const overtime = round2(overtimeHours * overtimeRate);
  const bonusBase = rates.bonusWageCeiling > 0 ? Math.min(basic, rates.bonusWageCeiling) : basic;
  const bonus = line.bonusApplicable !== false ? round2(bonusBase * (rates.bonusRate / 100)) : 0;
  const washingAllowance = round2(basic * (rates.washingAllowanceRate / 100));
  const otherAllowances = overtime;
  const totalAddition = round2(basic + bonus + washingAllowance + otherAllowances);
  const epfBase = rates.epfWageCeiling > 0 ? Math.min(basic, rates.epfWageCeiling) : basic;
  const providentFund = line.epfoApplicable ? Math.round(epfBase * (rates.epfRate / 100)) : 0;
  const esiWages = basic + overtime;
  const esiBase = rates.esiWageCeiling > 0 ? Math.min(esiWages, rates.esiWageCeiling) : esiWages;
  const esi = line.esicApplicable ? Math.round(esiBase * (rates.esiRate / 100)) : 0;
  const incomeTax = 0;
  const otherDeduction = 0;
  const totalDeduction = round2(providentFund + esi + incomeTax + otherDeduction);
  const netSalary = Math.round(totalAddition - totalDeduction);

  return {
    employeeName: line.employeeName,
    parentName: line.parentName || '',
    uan: line.uan || '',
    esicNumber: line.esicNumber || '',
    designation: line.designation || line.jobTitle || '',
    category: line.skillCategory || '',
    monthYear,
    dateOfIssue,
    attendance,
    dailyRate,
    basic,
    overtimeHours,
    overtime,
    bonus,
    washingAllowance,
    otherAllowances,
    totalAddition,
    providentFund,
    esi,
    incomeTax,
    otherDeduction,
    totalDeduction,
    netSalary,
    bankName: line.bankName,
    bankAccountNumber: line.bankAccountNumber,
    ifscCode: line.bankRoutingCode,
  };
}

const PAGE_WIDTH = 210;
const SLIP_HEIGHT = 148.5;
const MARGIN_X = 10;
const TABLE_WIDTH = PAGE_WIDTH - MARGIN_X * 2;
const STAMP_MAX_WIDTH = 66;
const STAMP_MAX_HEIGHT = 20;

export async function downloadSalarySlipsPdf(lines: PayrollLine[], fromDate: string, toDate: string, action: PdfAction = 'download') {
  const [{ jsPDF }, { default: autoTable }, company, register] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
    loadDocumentSettings('salary-slip'),
    loadDocumentSettings('wage-register', toDate.slice(0, 7)),
  ]);
  const rates: SalarySlipRates = {
    bonusRate: rateOf(register.bonusRate),
    bonusWageCeiling: rateOf(register.bonusWageCeiling),
    washingAllowanceRate: rateOf(company.washingAllowanceRate),
    epfRate: rateOf(register.epfRate),
    epfWageCeiling: rateOf(register.epfWageCeiling),
    esiRate: rateOf(register.esiRate),
    esiWageCeiling: rateOf(register.esiWageCeiling),
    overtimeHoursPerDay: rateOf(register.overtimeHoursPerDay) || 8,
    overtimeRateMultiplier: register.overtimeRateMultiplier?.trim() ? rateOf(register.overtimeRateMultiplier) : 1,
  };
  const signature = await loadSignatureImage(company.signatureImage);
  const pdf = new jsPDF({ format: 'a4', unit: 'mm' });
  const wagePeriod = wagePeriodLabel(fromDate, toDate);
  const dateOfIssue = wageIssueDate();

  const signatureFit = signature
    ? fitInto(signature, STAMP_MAX_WIDTH, STAMP_MAX_HEIGHT)
    : null;

  const addressText = company.address.replace(/\s*\n\s*/g, ' ').trim();
  const phoneText = company.phone?.trim() ? `Ph- ${company.phone.trim()}` : '';
  const bannerLines = [
    { text: company.annexure?.trim() || '', underline: true },
    { text: company.statutoryHeading?.trim() || '', underline: false },
    { text: company.formNumber?.trim() || '', underline: false },
    { text: company.ruleReference?.trim() || '', underline: false },
    { text: company.title?.trim() || 'Format for wages slip', underline: false },
  ].filter((item) => item.text);
  const firstBannerIndex = bannerLines.length > 0 && bannerLines[0].underline ? 0 : -1;

  lines.forEach((line, index) => {
    const slot = index % 2;
    if (index > 0 && slot === 0) pdf.addPage();
    const top = slot * SLIP_HEIGHT;
    const slip = buildSalarySlip(line, wagePeriod, rates, dateOfIssue);
    const center = { halign: 'center' as const };
    const bold = { fontStyle: 'bold' as const };

    autoTable(pdf, {
      startY: top + 6,
      margin: { left: MARGIN_X, right: MARGIN_X },
      tableWidth: TABLE_WIDTH,
      theme: 'grid',
      body: [
        ...bannerLines.map((item) => [{
          content: item.text,
          colSpan: 7,
          styles: { ...center, fontSize: 8.2, cellPadding: { top: 0.9, bottom: 0.9, left: 2, right: 2 } },
        }]),
        [
          { content: `Date of issue: ${slip.dateOfIssue}`, colSpan: 3 },
          { content: `Wage Period :- ${slip.monthYear}`, colSpan: 4 },
        ],
        [
          { content: `Name of the Establishment: ${company.companyName}`, colSpan: 5, styles: bold },
          { content: '', colSpan: 2, styles: bold },
        ],
        [
          { content: `Address: ${addressText}`, colSpan: 5, styles: bold },
          { content: phoneText, colSpan: 2, styles: bold },
        ],
        [
          { content: '1.', styles: center },
          'Name of the Employee:',
          { content: slip.employeeName.toUpperCase(), colSpan: 2 },
          '3. UAN NO.',
          { content: slip.uan, colSpan: 2 },
        ],
        [
          { content: '2.', styles: center },
          "Father's/Mother's/Spouse's Name:",
          { content: slip.parentName.toUpperCase(), colSpan: 2 },
          '4. ESIC NO.',
          { content: slip.esicNumber, colSpan: 2 },
        ],
        [
          { content: '5', styles: center },
          'Designation:',
          { content: slip.designation.toUpperCase(), colSpan: 2 },
          'Category-',
          { content: slip.category, colSpan: 2 },
        ],
        [
          { content: '6', styles: center },
          'Bank Account Number:',
          { content: slip.bankAccountNumber ? `A/C- ${slip.bankAccountNumber}` : 'A/C-', colSpan: 2 },
          'IFSC CODE :-',
          { content: slip.ifscCode, colSpan: 2 },
        ],
        [
          { content: '7', styles: center },
          'Total attendance/unit of work done:',
          { content: formatSlipNumber(slip.attendance), styles: center },
          { content: formatSlipNumber(slip.dailyRate), styles: center },
          'Bank Name :-',
          { content: slip.bankName, colSpan: 2 },
        ],
        [
          { content: '8', rowSpan: 2, styles: center },
          { content: 'Rate of wages payable', rowSpan: 2 },
          { content: 'BASIC+ DA', styles: center },
          { content: 'Bonus', styles: center },
          { content: 'Washing Allowance', styles: center },
          { content: 'Other allowances', styles: center },
          { content: 'Gross Wages Payable', styles: center },
        ],
        [
          { content: formatSlipNumber(slip.basic), styles: center },
          { content: formatSlipNumber(slip.bonus), styles: center },
          { content: formatSlipNumber(slip.washingAllowance), styles: center },
          { content: formatSlipNumber(slip.otherAllowances), styles: center },
          { content: formatSlipNumber(slip.totalAddition), styles: center },
        ],
        [
          { content: '9', styles: center },
          { content: 'Total deductions', rowSpan: 2 },
          { content: 'EPF', styles: center },
          { content: 'ESIC', styles: center },
          { content: 'Income Tax', styles: center },
          { content: 'Others Deduction', styles: center },
          { content: 'Total Deduction', styles: center },
        ],
        [
          { content: '10', styles: center },
          { content: formatSlipNumber(slip.providentFund), styles: center },
          { content: formatSlipNumber(slip.esi), styles: center },
          { content: formatSlipNumber(slip.incomeTax), styles: center },
          { content: formatSlipNumber(slip.otherDeduction), styles: center },
          { content: formatSlipNumber(slip.totalDeduction), styles: center },
        ],
        [
          { content: '11', styles: center },
          'Net wages paid',
          { content: `Rs. ${rupeesInWords(slip.netSalary)} Rupees Only`, colSpan: 4, styles: center },
          { content: formatSlipNumber(slip.netSalary), styles: center },
        ],
      ],
      styles: {
        font: 'helvetica',
        fontSize: 8,
        cellPadding: { top: 1.15, bottom: 1.15, left: 1.8, right: 1.8 },
        textColor: 0,
        lineColor: 0,
        lineWidth: 0.25,
        valign: 'middle',
      },
      columnStyles: {
        0: { cellWidth: 9 },
        1: { cellWidth: 48 },
        2: { cellWidth: 25 },
        3: { cellWidth: 23 },
        4: { cellWidth: 28 },
        5: { cellWidth: 28 },
        6: { cellWidth: 29 },
      },
      didDrawCell: (data) => {
        if (firstBannerIndex === 0 && data.section === 'body' && data.row.index === 0 && data.column.index === 0) {
          const text = bannerLines[0].text;
          pdf.setFont('helvetica', 'normal');
          pdf.setFontSize(8.2);
          const textWidth = pdf.getTextWidth(text);
          const centerX = data.cell.x + data.cell.width / 2;
          const underlineY = data.cell.y + data.cell.height / 2 + 1.5;
          pdf.setDrawColor(0);
          pdf.setLineWidth(0.2);
          pdf.line(centerX - textWidth / 2, underlineY, centerX + textWidth / 2, underlineY);
        }
      },
    });

    const tableEnd = (pdf as InstanceType<typeof jsPDF> & { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? top + 110;
    const slotBottom = top + SLIP_HEIGHT - 5;
    const rightEdge = PAGE_WIDTH - MARGIN_X;
    const signY = Math.min(slotBottom - 2, Math.max(tableEnd + 18, slotBottom - 4));
    const rawLabel = company.signatoryLabel?.trim() || '';
    const label = !rawLabel || /^propritior\s*\/\s*manager\s*:?$/i.test(rawLabel)
      ? '*Employer/Pay-in-charge signature'
      : rawLabel;

    pdf.setTextColor(0);
    pdf.setDrawColor(0);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8.5);
    const labelWidth = pdf.getTextWidth(label);
    if (signature && signatureFit) {
      const stampTop = Math.max(tableEnd + 2, signY - signatureFit.height - 4);
      const imageX = labelWidth > signatureFit.width
        ? rightEdge - labelWidth / 2 - signatureFit.width / 2
        : rightEdge - signatureFit.width;
      pdf.addImage(
        signature.dataUrl,
        signature.format.toUpperCase(),
        imageX,
        stampTop,
        signatureFit.width,
        signatureFit.height,
      );
    }
    pdf.text(label, rightEdge, signY, { align: 'right' });

    if (slot === 0 && index < lines.length - 1) {
      pdf.setLineDashPattern([1.5, 1.5], 0);
      pdf.setDrawColor(150);
      pdf.line(4, SLIP_HEIGHT, PAGE_WIDTH - 4, SLIP_HEIGHT);
      pdf.setLineDashPattern([], 0);
      pdf.setDrawColor(0);
    }
  });

  finishPdf(pdf, `salary-slips-${fromDate}-to-${toDate}.pdf`, action);
}
