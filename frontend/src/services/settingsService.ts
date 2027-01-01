import api from './api';

export type SalarySlipSettings = {
	annexure: string;
	statutoryHeading: string;
	formNumber: string;
	ruleReference: string;
	title: string;
	companyName: string;
	address: string;
	phone: string;
	washingAllowanceRate: string;
	signatoryLabel: string;
	signatureImage: string;
};

export type AppointmentLetterSettings = {
	companyName: string;
	registeredAddress: string;
	phone: string;
	email: string;
	refPrefix: string;
	title: string;
	shortName: string;
	salaryText: string;
	workingHours: string;
	leavePolicy: string;
	terms: string;
	closing: string;
	signatoryTitle: string;
	signatureImage: string;
};

export type WageRegisterSettings = {
	title: string;
	formTitle: string;
	contractorName: string;
	note: string;
	bonusRate: string;
	bonusWageCeiling: string;
	epfRate: string;
	epfWageCeiling: string;
	esiRate: string;
	esiWageCeiling: string;
	overtimeHoursPerDay: string;
	overtimeRateMultiplier: string;
	ratesEffectiveFrom: string;
	signatoryCompany: string;
	signatoryTitle: string;
	signatureImage: string;
};

export type BankLetterSettings = {
	companyName: string;
	address: string;
	phone: string;
	email: string;
	refPrefix: string;
	recipient: string;
	accountNumber: string;
	subject: string;
	requestLine: string;
	closing: string;
	signatoryName: string;
	signatoryCompany: string;
	signatoryTitle: string;
	signatoryPhone: string;
	signatureImage: string;
};

export type InvoiceSettings = {
	companyName: string;
	registeredAddress: string;
	phone: string;
	email: string;
	title: string;
	partyName: string;
	vendorCode: string;
	invoicePrefix: string;
	startNumber: string;
	epfRate: string;
	esicRate: string;
	esicWageCeiling: string;
	bonusRate: string;
	bonusWageCeiling: string;
	epfWageCeiling: string;
	contractorProfitRate: string;
	serviceChargeRate: string;
	relievingRate: string;
	monthDays: string;
	labourQtyType: string;
	ratesEffectiveFrom: string;
	signatoryCompany: string;
	signatoryTitle: string;
	signatureImage: string;
};

export type CoverLetterSettings = {
	companyName: string;
	registeredAddress: string;
	landline: string;
	phone: string;
	email: string;
	refPrefix: string;
	recipientTitle: string;
	salutation: string;
	subjectTemplate: string;
	introTemplate: string;
	enclosureList: string;
	paymentRequest: string;
	closing: string;
	signatoryCompany: string;
	signatoryTitle: string;
	signatureImage: string;
	undertakingTitle: string;
	contractorName: string;
	undertakingBody: string;
	undertakingDeclaration: string;
	place: string;
	undertakingSignatory: string;
};

/** Comma-separated PackDocumentKey order for Location → Get all documents. */
export type GetAllDocumentsSettings = {
	documentOrder: string;
};

export type DocumentSettingsMap = {
	'salary-slip': SalarySlipSettings;
	'appointment-letter': AppointmentLetterSettings;
	'wage-register': WageRegisterSettings;
	'bank-letter': BankLetterSettings;
	invoice: InvoiceSettings;
	'cover-letter': CoverLetterSettings;
	'get-all-documents': GetAllDocumentsSettings;
};

export type DocumentType = keyof DocumentSettingsMap;

export const SALARY_SLIP_DEFAULTS: SalarySlipSettings = {
	annexure: 'Annexure-III',
	statutoryHeading: 'Issuance of wages slip under section 50(3) of code on wages, 2019',
	formNumber: 'FORM-VIII-C',
	ruleReference: '(See rule 156)',
	title: 'Format for wages slip',
	companyName: 'M/s. SHREEJI CARETAKER COMPANY',
	address: 'N-33 , Govind Nagar , R.H.B. Colony , Kankroli , Distt-Rajsamand ( Raj. ) 313342',
	phone: '+91-2952-297415',
	washingAllowanceRate: '0',
	signatoryLabel: '*Employer/Pay-in-charge signature',
	signatureImage: '',
};

export const APPOINTMENT_LETTER_DEFAULTS: AppointmentLetterSettings = {
	companyName: 'M/s. SHREEJI CARETAKER COMPANY',
	registeredAddress: 'N-33, GOVIND NAGAR, R.H.B. COLONY, KANKROLI\nDistt :-Rajsamand , Pin :-313342 ( Rajasthan )',
	phone: '9784785808',
	email: 'shreejicaretaker2007@gmail.com',
	refPrefix: 'SCC/Appointment/',
	title: 'APPOINTMENT LETTER',
	shortName: 'Shreeji Caretaker Company',
	salaryText: 'As per Central Govt. minimum Wage Act. ("{area}" Class City)',
	workingHours: '8 Hrs. as per requirement',
	leavePolicy: 'Weekly off & Govt. Holidays',
	terms: [
		'Please sign the duly copy of the appointment letter signifying your acceptance.',
		'We welcome you to your and look forward to fruitful collaboration.',
		'This appointment letter is valid on Consent of terms & condition by employer.',
	].join('\n'),
	closing: 'With best Wishes,',
	signatoryTitle: 'Authorized signatory',
	signatureImage: '',
};

export const WAGE_REGISTER_DEFAULTS: WageRegisterSettings = {
	title: 'Register of wages',
	formTitle: '1(rule 78 (1) (a) (i) ) FORM XVII',
	contractorName: 'M/s.Shreeji Caretaker Company , kankroli , Distt- Rajsamand',
	note: 'Payment will be made as per central Govt. Minimum wages act. W.e.f-01-04-2026 ( "{area}" Class City )',
	bonusRate: '8.33',
	bonusWageCeiling: '21000',
	epfRate: '12',
	epfWageCeiling: '25000',
	esiRate: '0.75',
	esiWageCeiling: '21000',
	overtimeHoursPerDay: '8',
	overtimeRateMultiplier: '1',
	signatoryCompany: 'FOR:-SHREEJI CARETAKER COMPANY',
	ratesEffectiveFrom: '',
	signatoryTitle: 'Proprietor / Manager',
	signatureImage: '',
};

export const BANK_LETTER_DEFAULTS: BankLetterSettings = {
	companyName: 'M/s. SHREEJI CARETAKER COMPANY',
	address: 'Address:-N-33 , GOVIND NAGAR , R.H.B. COLONY, KANKROLI ,\nDISTT. RAJSAMAND ( RAJ. ) Pin:-313342',
	phone: '9784785808',
	email: 'shreejicaretaker2007@gmail.com',
	refPrefix: 'SCC/PNB-NEFT',
	recipient: 'The Branch Manager\nPanjab National Bank\nJ.K. Made , Kankroli\nDistt-Rajsamand ( Raj )',
	accountNumber: '409100C100000077',
	subject: 'Request for making Payment to our Employees by debiting to our Current Account No. {account} at Your Branch',
	requestLine: 'You are Requested to make a Payment an earliest please',
	closing: 'Thanking You ,',
	signatoryName: 'Prahlad Singh Solanki',
	signatoryCompany: 'M/S. Shreeji Caretaker Co.',
	signatoryTitle: 'Proprietor',
	signatoryPhone: '9784785808',
	signatureImage: '',
};

export const INVOICE_DEFAULTS: InvoiceSettings = {
	companyName: 'M/s. SHREEJI CARETAKER COMPANY',
	registeredAddress: 'N-33, GOVIND NAGAR, R.H.B. COLONY, KANKROLI\nDistt :-Rajsamand , Pin :-313342 ( Rajasthan )',
	phone: '9784785808',
	email: 'shreejicaretaker2007@gmail.com',
	title: 'INVOICE BREAKUP',
	partyName: 'M/s. Shreeji Caretaker Company, Kankroli, Distt- Rajsamand (Raj.)',
	vendorCode: '2100020771',
	invoicePrefix: 'AMC',
	startNumber: '1',
	epfRate: '13',
	esicRate: '3.25',
	esicWageCeiling: '21000',
	bonusRate: '8.33',
	bonusWageCeiling: '21000',
	epfWageCeiling: '0',
	contractorProfitRate: '6.5',
	serviceChargeRate: '3.26',
	relievingRate: '16.6667',
	monthDays: '26',
	labourQtyType: 'mandays',
	ratesEffectiveFrom: '',
	signatoryCompany: 'For:-M/S.Shreeji Caretaker company',
	signatoryTitle: 'Proprietor / manager',
	signatureImage: '',
};

export const COVER_LETTER_DEFAULTS: CoverLetterSettings = {
	companyName: 'M/S. SHREEJI CARETAKER COMPANY',
	registeredAddress: 'N-33, GOVIND NAGAR, R.H.B. COLONY, KANKROLI\nDistt :-Rajsamand , Pin :-313342 ( Rajasthan )',
	landline: '02952-297415',
	phone: '9784785808',
	email: 'shreejicaretaker2007@gmail.com',
	refPrefix: 'SCC/',
	recipientTitle: 'The Sr. General Manager',
	salutation: 'Resp. Sir,',
	subjectTemplate: 'Submitting {raOrdinal} R. A. Bill For {workTitle}',
	introTemplate: 'The Invoice in Respect of {workTitle} for the Month of {month} is Submitting here with following document.',
	enclosureList: [
		'(A) Invoice for Month of {month}',
		'(B) Attendance Sheet for month of {month}',
		'(C) Wages Sheet for Month of {month}',
		'(D) E-Payment Statement of {month}',
		'(E) EPF ECR Statement of Month of {month}',
		'(F) ESIC ECR Statement of Month of {month}',
	].join('\n'),
	paymentRequest: 'You are Requested to make a Payment an earliest please',
	closing: 'Thanking You,',
	signatoryCompany: 'M/S. Shreeji Caretaker Co.',
	signatoryTitle: 'Proprietor / Manager',
	signatureImage: '',
	undertakingTitle: 'UNDERTAKING REGARDING LABOUR PAYMENT STATUTORY REQUIREMENT TO BE FURNISHED BY CONTRACTOR.',
	contractorName: 'M/s. Shreeji Caretaker Company, Kankroli, Distt-Rajsamand ( Raj. )',
	undertakingBody: 'This is Certify that we have made all labour payments for the Month of {month} As per Minimum wages of Central Govt. or State Govt. which is higher and fulfilled all statutory contractual requirement as per clause of Gem Contract and no other payment in this regard is pending from us. Further we confirm that all statutory requirement have been complied with by us and in case of any default is reported against us, we shall be solely responsible for the same.',
	undertakingDeclaration: 'It is solemnly declare that the above information is correct to the best of my knowledge and belief.',
	place: 'Rajsamand',
	undertakingSignatory: 'For-Shreeji Caretaker Company\nSignature of Authorised Person',
};

export const GET_ALL_DOCUMENTS_DEFAULTS: GetAllDocumentsSettings = {
	documentOrder: [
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
	].join(','),
};

export const DOCUMENT_DEFAULTS: DocumentSettingsMap = {
	'salary-slip': SALARY_SLIP_DEFAULTS,
	'appointment-letter': APPOINTMENT_LETTER_DEFAULTS,
	'wage-register': WAGE_REGISTER_DEFAULTS,
	'bank-letter': BANK_LETTER_DEFAULTS,
	invoice: INVOICE_DEFAULTS,
	'cover-letter': COVER_LETTER_DEFAULTS,
	'get-all-documents': GET_ALL_DOCUMENTS_DEFAULTS,
};

/** Earlier rate values, valid from `fromMonth` up to the month before `toMonth`. */
export type RatePeriod = { values: Record<string, string>; fromMonth: string; toMonth: string; changedAt: string };

type Saved<T extends DocumentType> = DocumentSettingsMap[T] & { updatedAt: string | null; rateHistory?: RatePeriod[] };

/** With `month` (YYYY-MM), rates are the ones that were valid in that month. */
export async function getDocumentSettings<T extends DocumentType>(type: T, signal?: AbortSignal, month?: string) {
	const { data } = await api.get<{ settings: Saved<T> }>(`/settings/documents/${type}`, { signal, params: month ? { month } : undefined });
	return data.settings;
}

export async function updateDocumentSettings<T extends DocumentType>(type: T, input: DocumentSettingsMap[T]) {
	const { data } = await api.put<{ settings: Saved<T> }>(`/settings/documents/${type}`, input);
	return data.settings;
}

export async function uploadSignatureImage(image: Blob, fileName: string) {
	const formData = new FormData();
	formData.append('signature', image, fileName);
	const { data } = await api.post<{ image: { url: string; width: number; height: number } }>('/settings/signature', formData);
	return data.image;
}

/** Loads a document's settings for PDF generation, falling back to the defaults if the request fails. */
export async function loadDocumentSettings<T extends DocumentType>(type: T, month?: string): Promise<DocumentSettingsMap[T]> {
	try {
		return { ...DOCUMENT_DEFAULTS[type], ...(await getDocumentSettings(type, undefined, month)) };
	} catch {
		return DOCUMENT_DEFAULTS[type];
	}
}
