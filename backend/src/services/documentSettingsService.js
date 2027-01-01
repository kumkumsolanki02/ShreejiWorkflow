const DocumentSettings = require('../models/DocumentSettings');
const { normalizeAreaPlaceholder } = require('../utils/areaClass');
const { httpError } = require('../utils/httpError');
const { deleteSignatureImage, isSignatureUrl } = require('./cloudinaryService');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Values that price an invoice or a wage register; earlier values are kept so old months use old rates. */
const RATE_FIELDS = {
	invoice: ['epfRate', 'epfWageCeiling', 'esicRate', 'esicWageCeiling', 'bonusRate', 'bonusWageCeiling', 'contractorProfitRate', 'serviceChargeRate', 'relievingRate', 'monthDays'],
	wageRegister: ['bonusRate', 'bonusWageCeiling', 'epfRate', 'epfWageCeiling', 'esiRate', 'esiWageCeiling', 'overtimeHoursPerDay', 'overtimeRateMultiplier'],
};

/** Field rules per document; `default` is used until an admin saves the document. */
const DOCUMENT_FIELDS = {
	salarySlip: {
		annexure: { label: 'Annexure label', max: 40, default: 'Annexure-III' },
		statutoryHeading: { label: 'Statutory heading', max: 160, default: 'Issuance of wages slip under section 50(3) of code on wages, 2019' },
		formNumber: { label: 'Form number', max: 40, default: 'FORM-VIII-C' },
		ruleReference: { label: 'Rule reference', max: 60, default: '(See rule 156)' },
		title: { label: 'Slip title', max: 60, required: true, default: 'Format for wages slip' },
		companyName: { label: 'Company name', max: 120, required: true, default: 'M/s. SHREEJI CARETAKER COMPANY' },
		address: { label: 'Address', max: 250, default: 'N-33 , Govind Nagar , R.H.B. Colony , Kankroli , Distt-Rajsamand ( Raj. ) 313342' },
		phone: { label: 'Phone number', max: 40, default: '+91-2952-297415' },
		washingAllowanceRate: { label: 'Washing allowance rate (%)', max: 10, number: { min: 0, max: 100 }, default: '0' },
		signatoryLabel: { label: 'Signatory label', max: 60, default: '*Employer/Pay-in-charge signature' },
		signatureImage: { label: 'Signature image', max: 500, cloudinaryImage: true, default: '' },
	},
	appointmentLetter: {
		companyName: { label: 'Company name', max: 120, required: true, default: 'M/s. SHREEJI CARETAKER COMPANY' },
		registeredAddress: { label: 'Registered address', max: 300, default: 'N-33, GOVIND NAGAR, R.H.B. COLONY, KANKROLI\nDistt :-Rajsamand , Pin :-313342 ( Rajasthan )' },
		phone: { label: 'Mobile number', max: 40, default: '9784785808' },
		email: { label: 'Company email', max: 120, email: true, default: 'shreejicaretaker2007@gmail.com' },
		refPrefix: { label: 'Reference prefix', max: 60, default: 'SCC/Appointment/' },
		title: { label: 'Letter title', max: 60, required: true, default: 'APPOINTMENT LETTER' },
		shortName: { label: 'Company name in letter body', max: 120, required: true, default: 'Shreeji Caretaker Company' },
		salaryText: { label: 'Salary text', max: 200, default: 'As per Central Govt. minimum Wage Act. ("{area}" Class City)' },
		workingHours: { label: 'Working hours', max: 120, default: '8 Hrs. as per requirement' },
		leavePolicy: { label: 'Leave policy', max: 120, default: 'Weekly off & Govt. Holidays' },
		terms: {
			label: 'Terms and conditions',
			max: 1500,
			default: [
				'Please sign the duly copy of the appointment letter signifying your acceptance.',
				'We welcome you to your and look forward to fruitful collaboration.',
				'This appointment letter is valid on Consent of terms & condition by employer.',
			].join('\n'),
		},
		closing: { label: 'Closing line', max: 60, default: 'With best Wishes,' },
		signatoryTitle: { label: 'Signatory title', max: 60, default: 'Authorized signatory' },
		signatureImage: { label: 'Signature image', max: 500, cloudinaryImage: true, default: '' },
	},
	wageRegister: {
		title: { label: 'Register title', max: 80, required: true, default: 'Register of wages' },
		formTitle: { label: 'Form reference', max: 120, default: '1(rule 78 (1) (a) (i) ) FORM XVII' },
		contractorName: { label: 'Name of contractor', max: 200, required: true, default: 'M/s.Shreeji Caretaker Company , kankroli , Distt- Rajsamand' },
		note: { label: 'Footer note', max: 300, default: 'Payment will be made as per central Govt. Minimum wages act. W.e.f-01-04-2026 ( "{area}" Class City )' },
		bonusRate: { label: 'Bonus rate (%)', max: 10, number: { min: 0, max: 100 }, required: true, default: '8.33' },
		bonusWageCeiling: { label: 'Bonus wage ceiling', max: 12, number: { min: 0, max: 10000000 }, default: '21000' },
		epfRate: { label: 'EPF rate (%)', max: 10, number: { min: 0, max: 100 }, required: true, default: '12' },
		epfWageCeiling: { label: 'EPF wage ceiling', max: 12, number: { min: 0, max: 10000000 }, default: '25000' },
		esiRate: { label: 'ESI rate (%)', max: 10, number: { min: 0, max: 100 }, required: true, default: '0.75' },
		esiWageCeiling: { label: 'ESI wage ceiling', max: 12, number: { min: 0, max: 10000000 }, default: '21000' },
		overtimeHoursPerDay: { label: 'Normal working hours in a day', max: 5, number: { min: 1, max: 24 }, blankUsesDefault: true, default: '8' },
		overtimeRateMultiplier: { label: 'Overtime rate (times the hourly wage)', max: 5, number: { min: 0, max: 10 }, blankUsesDefault: true, default: '1' },
		ratesEffectiveFrom: { label: 'Rates effective from', max: 7, month: true, default: '' },
		signatoryCompany: { label: 'Signatory company line', max: 120, default: 'FOR:-SHREEJI CARETAKER COMPANY' },
		signatoryTitle: { label: 'Signatory title', max: 60, default: 'Proprietor / Manager' },
		signatureImage: { label: 'Signature image', max: 500, cloudinaryImage: true, default: '' },
	},
	bankLetter: {
		companyName: { label: 'Company name', max: 120, required: true, default: 'M/s. SHREEJI CARETAKER COMPANY' },
		address: {
			label: 'Address',
			max: 300,
			default: 'Address:-N-33 , GOVIND NAGAR , R.H.B. COLONY, KANKROLI ,\nDISTT. RAJSAMAND ( RAJ. ) Pin:-313342',
		},
		phone: { label: 'Mobile', max: 30, default: '9784785808' },
		email: { label: 'Email', max: 254, email: true, default: 'shreejicaretaker2007@gmail.com' },
		refPrefix: { label: 'Reference prefix', max: 60, required: true, default: 'SCC/PNB-NEFT' },
		recipient: {
			label: 'Bank address',
			max: 400,
			required: true,
			default: 'The Branch Manager\nPanjab National Bank\nJ.K. Made , Kankroli\nDistt-Rajsamand ( Raj )',
		},
		accountNumber: { label: 'Current account number', max: 34, required: true, default: '409100C100000077' },
		subject: {
			label: 'Subject',
			max: 300,
			required: true,
			default: 'Request for making Payment to our Employees by debiting to our Current Account No. {account} at Your Branch',
		},
		requestLine: { label: 'Request line', max: 200, default: 'You are Requested to make a Payment an earliest please' },
		closing: { label: 'Closing', max: 60, default: 'Thanking You ,' },
		signatoryName: { label: 'Signatory name', max: 100, default: 'Prahlad Singh Solanki' },
		signatoryCompany: { label: 'Signatory company', max: 120, default: 'M/S. Shreeji Caretaker Co.' },
		signatoryTitle: { label: 'Signatory title', max: 60, default: 'Proprietor' },
		signatoryPhone: { label: 'Signatory mobile', max: 30, default: '9784785808' },
		signatureImage: { label: 'Signature image', max: 500, cloudinaryImage: true, default: '' },
	},
	invoice: {
		companyName: { label: 'Company name', max: 120, required: true, default: 'M/s. SHREEJI CARETAKER COMPANY' },
		registeredAddress: { label: 'Registered address', max: 300, default: 'N-33, GOVIND NAGAR, R.H.B. COLONY, KANKROLI\nDistt :-Rajsamand , Pin :-313342 ( Rajasthan )' },
		phone: { label: 'Mobile number', max: 40, default: '9784785808' },
		email: { label: 'Company email', max: 120, email: true, default: 'shreejicaretaker2007@gmail.com' },
		title: { label: 'Invoice title', max: 60, required: true, default: 'INVOICE BREAKUP' },
		partyName: { label: 'Name of party', max: 200, required: true, default: 'M/s. Shreeji Caretaker Company, Kankroli, Distt- Rajsamand (Raj.)' },
		vendorCode: { label: 'Vendor code', max: 40, default: '2100020771' },
		invoicePrefix: { label: 'Invoice number prefix', max: 30, required: true, default: 'AMC' },
		startNumber: { label: 'First invoice number of the year', max: 8, number: { min: 1, max: 9999999 }, default: '1' },
		epfRate: { label: 'EPF on wages (%)', max: 10, number: { min: 0, max: 100 }, default: '13' },
		esicRate: { label: 'ESIC on wages (%)', max: 10, number: { min: 0, max: 100 }, default: '3.25' },
		esicWageCeiling: { label: 'ESIC wage ceiling per month', max: 12, number: { min: 0, max: 10000000 }, blankUsesDefault: true, default: '21000' },
		bonusRate: { label: 'Bonus on wages (%)', max: 10, number: { min: 0, max: 100 }, default: '8.33' },
		bonusWageCeiling: { label: 'Bonus wage ceiling per month', max: 12, number: { min: 0, max: 10000000 }, blankUsesDefault: true, default: '21000' },
		epfWageCeiling: { label: 'EPF wage ceiling per month', max: 12, number: { min: 0, max: 10000000 }, blankUsesDefault: true, default: '0' },
		contractorProfitRate: { label: 'Contractor profit (%)', max: 10, number: { min: 0, max: 100 }, blankUsesDefault: true, default: '6.5' },
		serviceChargeRate: { label: 'Service charge (%)', max: 10, number: { min: 0, max: 100 }, default: '3.26' },
		relievingRate: { label: 'Relieving charge (% of rate)', max: 10, number: { min: 0, max: 100 }, default: '16.6667' },
		monthDays: { label: 'Paid days in a month', max: 3, number: { min: 1, max: 31 }, default: '26' },
		labourQtyType: { label: 'Labour quantity type', max: 20, options: ['mandays', 'manmonths', 'persons'], default: 'mandays' },
		ratesEffectiveFrom: { label: 'Rates effective from', max: 7, month: true, default: '' },
		signatoryCompany: { label: 'Signatory company line', max: 120, default: 'For:-M/S.Shreeji Caretaker company' },
		signatoryTitle: { label: 'Signatory title', max: 60, default: 'Proprietor / manager' },
		signatureImage: { label: 'Signature / stamp image', max: 500, cloudinaryImage: true, default: '' },
	},
	coverLetter: {
		companyName: { label: 'Company name', max: 120, required: true, default: 'M/S. SHREEJI CARETAKER COMPANY' },
		registeredAddress: {
			label: 'Registered address',
			max: 300,
			default: 'N-33, GOVIND NAGAR, R.H.B. COLONY, KANKROLI\nDistt :-Rajsamand , Pin :-313342 ( Rajasthan )',
		},
		landline: { label: 'Phone number', max: 40, default: '02952-297415' },
		phone: { label: 'Mobile number', max: 40, default: '9784785808' },
		email: { label: 'Company email', max: 120, email: true, default: 'shreejicaretaker2007@gmail.com' },
		refPrefix: { label: 'Reference prefix', max: 80, required: true, default: 'SCC/' },
		recipientTitle: { label: 'Recipient title (after To,)', max: 120, default: 'The Sr. General Manager' },
		salutation: { label: 'Salutation', max: 40, default: 'Resp. Sir,' },
		subjectTemplate: {
			label: 'Subject template',
			max: 400,
			required: true,
			default: 'Submitting {raOrdinal} R. A. Bill For {workTitle}',
		},
		introTemplate: {
			label: 'Intro paragraph',
			max: 600,
			required: true,
			default: 'The Invoice in Respect of {workTitle} for the Month of {month} is Submitting here with following document.',
		},
		enclosureList: {
			label: 'Enclosed documents',
			max: 800,
			default: [
				'(A) Invoice for Month of {month}',
				'(B) Attendance Sheet for month of {month}',
				'(C) Wages Sheet for Month of {month}',
				'(D) E-Payment Statement of {month}',
				'(E) EPF ECR Statement of Month of {month}',
				'(F) ESIC ECR Statement of Month of {month}',
			].join('\n'),
		},
		paymentRequest: { label: 'Payment request line', max: 200, default: 'You are Requested to make a Payment an earliest please' },
		closing: { label: 'Closing', max: 60, default: 'Thanking You,' },
		signatoryCompany: { label: 'Signatory company', max: 120, default: 'M/S. Shreeji Caretaker Co.' },
		signatoryTitle: { label: 'Signatory title', max: 60, default: 'Proprietor / Manager' },
		signatureImage: { label: 'Signature image', max: 500, cloudinaryImage: true, default: '' },
		undertakingTitle: {
			label: 'Undertaking title',
			max: 200,
			required: true,
			default: 'UNDERTAKING REGARDING LABOUR PAYMENT STATUTORY REQUIREMENT TO BE FURNISHED BY CONTRACTOR.',
		},
		contractorName: {
			label: 'Name of contractor',
			max: 200,
			required: true,
			default: 'M/s. Shreeji Caretaker Company, Kankroli, Distt-Rajsamand ( Raj. )',
		},
		undertakingBody: {
			label: 'Undertaking body',
			max: 1200,
			required: true,
			default: 'This is Certify that we have made all labour payments for the Month of {month} As per Minimum wages of Central Govt. or State Govt. which is higher and fulfilled all statutory contractual requirement as per clause of Gem Contract and no other payment in this regard is pending from us. Further we confirm that all statutory requirement have been complied with by us and in case of any default is reported against us, we shall be solely responsible for the same.',
		},
		undertakingDeclaration: {
			label: 'Undertaking declaration',
			max: 300,
			default: 'It is solemnly declare that the above information is correct to the best of my knowledge and belief.',
		},
		place: { label: 'Place', max: 80, default: 'Rajsamand' },
		undertakingSignatory: {
			label: 'Undertaking signatory lines',
			max: 200,
			default: 'For-Shreeji Caretaker Company\nSignature of Authorised Person',
		},
	},
	getAllDocuments: {
		documentOrder: {
			label: 'Document order',
			max: 500,
			required: true,
			default: [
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
		},
	},
};

const GET_ALL_DOCUMENT_KEYS = new Set(
	String(DOCUMENT_FIELDS.getAllDocuments.documentOrder.default).split(',').map((key) => key.trim()).filter(Boolean),
);

function normalizeGetAllDocumentOrder(raw = '') {
	const seen = new Set();
	const ordered = [];
	for (const part of String(raw || '').split(/[,\n]+/)) {
		const key = part.trim();
		if (!key || seen.has(key) || !GET_ALL_DOCUMENT_KEYS.has(key)) continue;
		seen.add(key);
		ordered.push(key);
	}
	for (const key of GET_ALL_DOCUMENT_KEYS) {
		if (seen.has(key)) continue;
		ordered.push(key);
	}
	return ordered.join(',');
}

const ROUTE_TYPES = {
	'salary-slip': 'salarySlip',
	'appointment-letter': 'appointmentLetter',
	'wage-register': 'wageRegister',
	'bank-letter': 'bankLetter',
	invoice: 'invoice',
	'cover-letter': 'coverLetter',
	'get-all-documents': 'getAllDocuments',
};

function resolveType(type) {
	const key = ROUTE_TYPES[type] || (DOCUMENT_FIELDS[type] ? type : null);
	if (!key) throw httpError(404, 'Unknown document type.');
	return key;
}

function defaultsFor(key) {
	return Object.fromEntries(Object.entries(DOCUMENT_FIELDS[key]).map(([field, rule]) => [field, rule.default]));
}

function publicSettings(key, document) {
	const saved = document?.values || {};
	const values = defaultsFor(key);
	Object.keys(values).forEach((field) => {
		if (typeof saved[field] === 'string') values[field] = saved[field];
	});
	// Older invoice settings stored contractor profit as overheadRate.
	if (key === 'invoice' && typeof saved.contractorProfitRate !== 'string' && typeof saved.overheadRate === 'string') {
		values.contractorProfitRate = saved.overheadRate;
	}
	// Older Class City wording used a fixed "C"; keep the editable template on {area}.
	if (key === 'appointmentLetter' && typeof values.salaryText === 'string') {
		values.salaryText = normalizeAreaPlaceholder(values.salaryText);
	}
	if (key === 'wageRegister' && typeof values.note === 'string') {
		values.note = normalizeAreaPlaceholder(values.note);
	}
	if (key === 'getAllDocuments' && typeof values.documentOrder === 'string') {
		values.documentOrder = normalizeGetAllDocumentOrder(values.documentOrder);
	}
	// Replace the legacy salary slip signatory default with the FORM-VIII-C label.
	if (key === 'salarySlip' && /^propritior\s*\/\s*manager\s*:?$/i.test(String(values.signatoryLabel || '').trim())) {
		values.signatoryLabel = DOCUMENT_FIELDS.salarySlip.signatoryLabel.default;
	}
	const history = RATE_FIELDS[key]
		? { rateHistory: (document?.rateHistory || []).map(({ values: old, fromMonth, toMonth, changedAt }) => ({
			values: migrateInvoiceRateValues(old),
			fromMonth,
			toMonth,
			changedAt,
		})) }
		: {};
	return { ...values, ...history, updatedAt: document?.updatedAt || null };
}

function migrateInvoiceRateValues(old = {}) {
	const values = { ...(old || {}) };
	if (typeof values.contractorProfitRate !== 'string' && typeof values.overheadRate === 'string') {
		values.contractorProfitRate = values.overheadRate;
	}
	return values;
}

function currentMonth() {
	return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
}

/** Document settings with the rate values that were valid in `month` (YYYY-MM). */
async function getSettingsFor(type, month) {
	const key = resolveType(type);
	const document = await DocumentSettings.findOne({ key }).lean();
	const { rateHistory = [], ...current } = publicSettings(key, document);
	if (!RATE_FIELDS[key] || !MONTH_PATTERN.test(month || '')) return current;
	if (!current.ratesEffectiveFrom || month >= current.ratesEffectiveFrom || !rateHistory.length) return current;
	const covering = [...rateHistory].reverse().find((period) => (period.fromMonth || '') <= month && month < period.toMonth);
	const oldest = [...rateHistory].sort((left, right) => (left.fromMonth || '').localeCompare(right.fromMonth || ''))[0];
	const period = covering || oldest;
	const periodValues = key === 'invoice' ? migrateInvoiceRateValues(period.values) : (period.values || {});
	// An overtime rate missing from a period was never saved before it, so it held its default.
	const old = Object.fromEntries(RATE_FIELDS[key]
		.filter((field) => typeof periodValues?.[field] === 'string' || DOCUMENT_FIELDS[key][field].blankUsesDefault)
		.map((field) => [field, typeof periodValues?.[field] === 'string' ? periodValues[field] : DOCUMENT_FIELDS[key][field].default]));
	return { ...current, ...old };
}

function getInvoiceSettingsFor(month) {
	return getSettingsFor('invoice', month);
}

/** Archives the rate values being replaced and dates the new ones (this month unless the admin chose one). */
function rateHistoryFor(key, previous, values) {
	const fields = RATE_FIELDS[key];
	const before = publicSettings(key, previous);
	const changed = fields.some((field) => before[field] !== values[field]);
	if (!changed) {
		if (!values.ratesEffectiveFrom && previous?.rateHistory?.length) values.ratesEffectiveFrom = before.ratesEffectiveFrom;
		return previous?.rateHistory;
	}
	const chosen = values.ratesEffectiveFrom !== before.ratesEffectiveFrom ? values.ratesEffectiveFrom : '';
	values.ratesEffectiveFrom = chosen || currentMonth();
	// Rates replaced from a month on or before their own start never applied, so they are not kept as a period.
	if (before.ratesEffectiveFrom && values.ratesEffectiveFrom <= before.ratesEffectiveFrom) return previous?.rateHistory || [];
	// Rates that were never saved held their default, which getSettingsFor assumes for periods without them.
	const archived = fields.filter((field) => !DOCUMENT_FIELDS[key][field].blankUsesDefault || typeof previous?.values?.[field] === 'string');
	return [
		...(previous?.rateHistory || []),
		{
			values: Object.fromEntries(archived.map((field) => [field, before[field]])),
			fromMonth: before.ratesEffectiveFrom || '',
			toMonth: values.ratesEffectiveFrom,
			changedAt: new Date(),
		},
	];
}

async function getDocumentSettings(type) {
	const key = resolveType(type);
	const document = await DocumentSettings.findOne({ key }).lean();
	return publicSettings(key, document);
}

async function updateDocumentSettings(user, type, input = {}) {
	if (user.role !== 'admin') throw httpError(403, 'Only admins can update document settings.');
	const key = resolveType(type);
	const values = {};

	Object.entries(DOCUMENT_FIELDS[key]).forEach(([field, rule]) => {
		const raw = typeof input[field] === 'string' ? input[field] : '';
		const value = raw.replace(/\r\n/g, '\n').trim() || (rule.blankUsesDefault ? rule.default : '');
		if (rule.required && !value) throw httpError(400, `${rule.label} is required.`);
		if (rule.cloudinaryImage && value && !isSignatureUrl(value)) throw httpError(400, `${rule.label} must be uploaded through the signature upload.`);
		if (value.length > rule.max) throw httpError(400, `${rule.label} must be ${rule.max} characters or fewer.`);
		if (rule.email && value && !EMAIL_PATTERN.test(value)) throw httpError(400, `Enter a valid ${rule.label.toLowerCase()}.`);
		if (rule.options && value && !rule.options.includes(value)) throw httpError(400, `Choose a valid ${rule.label.toLowerCase()}.`);
		if (rule.month && value && !MONTH_PATTERN.test(value)) throw httpError(400, `${rule.label} must be a month (YYYY-MM).`);
		if (rule.number && value) {
			const number = Number(value);
			if (!/^\d+(\.\d+)?$/.test(value) || number < rule.number.min || number > rule.number.max) {
				throw httpError(400, `${rule.label} must be a number between ${rule.number.min} and ${rule.number.max}.`);
			}
		}
		values[field] = rule.email ? value.toLowerCase() : value;
	});

	if (key === 'getAllDocuments') {
		values.documentOrder = normalizeGetAllDocumentOrder(values.documentOrder);
	}

	const imageFields = Object.keys(DOCUMENT_FIELDS[key]).filter((field) => DOCUMENT_FIELDS[key][field].cloudinaryImage);
	const previous = imageFields.length || RATE_FIELDS[key] ? await DocumentSettings.findOne({ key }).lean() : null;
	const rateHistory = RATE_FIELDS[key] ? rateHistoryFor(key, previous, values) : undefined;

	const document = await DocumentSettings.findOneAndUpdate(
		{ key },
		{ $set: { values, ...(rateHistory ? { rateHistory } : {}) } },
		{ returnDocument: 'after', upsert: true, runValidators: true, setDefaultsOnInsert: true },
	).lean();

	const replaced = imageFields
		.map((field) => previous?.values?.[field])
		.filter((url, index) => url && url !== values[imageFields[index]]);
	if (replaced.length) {
		const others = await DocumentSettings.find({ key: { $ne: key } }).lean();
		const stillUsed = new Set(others.flatMap((other) => Object.values(other.values || {})));
		await Promise.all(replaced.filter((url) => !stillUsed.has(url)).map(deleteSignatureImage));
	}
	return publicSettings(key, document);
}

module.exports = { DOCUMENT_FIELDS, getDocumentSettings, getInvoiceSettingsFor, getSettingsFor, updateDocumentSettings };
