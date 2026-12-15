import { Box, Flex, Image, SimpleGrid, Text } from '@chakra-ui/react';
import { FormInput, FormTextarea } from '../../../components/ui';
import {
	coverLetterReference,
	coverMonthLabel,
	raOrdinal,
} from '../../Organizations/utils/coverLetterExport';
import useDocumentSettings from '../hooks/useDocumentSettings';
import DocumentSettingsLayout, { FormSection, PaperPreview } from './DocumentSettingsLayout';
import SignatureUploadField from './SignatureUploadField';

const PREVIEW_WORK = 'B-42 , MANIPURAM , BHOPAL , DISTT-BHOPAL ( MP )';
const PREVIEW_MONTH = '2026-10';
const PREVIEW_RA = 16;

function CoverLetterSettingsPanel() {
	const settings = useDocumentSettings('cover-letter', 'Cover letter settings saved');
	const { values, setField } = settings;
	const monthLabel = coverMonthLabel(PREVIEW_MONTH);
	const placeholders = {
		raOrdinal: raOrdinal(PREVIEW_RA),
		workTitle: PREVIEW_WORK,
		month: monthLabel,
	};
	const fill = (template: string) => template.replace(/\{(raOrdinal|workTitle|month)\}/gi, (_, key: string) => placeholders[key as keyof typeof placeholders] ?? '');
	const reference = coverLetterReference({
		letter: values,
		opNumber: 'PG-BHADRAVATI/INV-GH',
		month: PREVIEW_MONTH,
		raBillNo: PREVIEW_RA,
	});
	const enclosures = values.enclosureList.split('\n').map((line) => fill(line.trim())).filter(Boolean);
	const addressLines = values.registeredAddress.split('\n').map((line) => line.trim()).filter(Boolean);
	const contact = [values.landline.trim() ? `Phone No.-${values.landline.trim()}` : '', values.phone.trim() ? `Mob-${values.phone.trim()}` : ''].filter(Boolean).join(' ');

	return (
		<DocumentSettingsLayout
			icon={<Text as="span" fontSize="sm" fontWeight="800" lineHeight="1">✉</Text>}
			title="Cover letter"
			subtitle="Opening letter and labour-payment undertaking for Location → Get all documents. To, uses the organization address. {workTitle} uses Invoice setup Name of work, or the location work name. Invoice date, RA bill and LOA come from the location invoice."
			isLoading={settings.isLoading}
			isSaving={settings.isSaving}
			isDirty={settings.isDirty}
			loadError={settings.loadError}
			formError={settings.formError}
			updatedAt={settings.updatedAt}
			onSubmit={(event) => void settings.submit(event)}
			onDiscard={settings.discard}
			onRestoreDefaults={settings.restoreDefaults}
			preview={(
				<PaperPreview label="Live preview" fontFamily="Arial, Helvetica, sans-serif" fontSize="9px" lineHeight="1.45">
					<Text textAlign="center" fontWeight="800" fontSize="sm">{values.companyName || 'Company name'}</Text>
					<Box textAlign="center" fontSize="7.5px" fontWeight="600">
						{addressLines.map((line, index) => (
							<Text key={`${line}-${index}`}>
								{index === 0 ? `Registered address:-${line}` : line}
								{index === addressLines.length - 1 && contact ? ` ${contact}` : ''}
							</Text>
						))}
						{values.email ? <Text>Mail to:- {values.email}</Text> : null}
					</Box>
					<Box mt={1} borderTop="2px solid" borderColor="#1a1a1a" />
					<Flex mt={1.5} justify="space-between" fontSize="8px" fontWeight="700">
						<Text>Ref:- {reference}</Text>
						<Text>Date-21-11-2026</Text>
					</Flex>
					<Box mt={1.5} fontSize="8px" lineHeight="1.45">
						<Text fontWeight="700">To,</Text>
						{values.recipientTitle ? <Text fontWeight="700">{values.recipientTitle}</Text> : null}
						<Text fontWeight="400">Power Grid Corporation of India Ltd.</Text>
						<Text fontWeight="400">2 X 500 MW HVDC ,BTB Station & 400 KV HV AC S/S ,</Text>
						<Text fontWeight="400">Near Sumthana Village , Tehsil- Bhadrawati ,</Text>
						<Text fontWeight="400">Distt-Chandarapur , Maharstra -442902</Text>
					</Box>
					<Text mt={1} fontSize="8px" fontWeight="700">Sub :- {fill(values.subjectTemplate)}</Text>
					{values.salutation ? <Text mt={1} fontSize="8px">{values.salutation}</Text> : null}
					<Text mt={1} fontSize="8px">1. {fill(values.introTemplate)}</Text>
					<Box mt={1} pl={2} fontSize="8px" display="flex" flexDirection="column" gap="3px">
						{enclosures.map((line) => <Text key={line}>{line}</Text>)}
					</Box>
					{values.paymentRequest ? <Text mt={1} fontSize="8px">2. {values.paymentRequest}</Text> : null}
					{values.closing ? <Text mt={1} fontSize="8px">{values.closing}</Text> : null}
					<Box mt={1} h="24px" display="flex" alignItems="flex-end">
						{values.signatureImage ? <Image src={values.signatureImage} alt="Signature" maxH="24px" maxW="80px" objectFit="contain" /> : null}
					</Box>
					<Box fontSize="8px" fontWeight="700">
						{values.signatoryCompany ? <Text>{values.signatoryCompany}</Text> : null}
						{values.signatoryTitle ? <Text>{values.signatoryTitle}</Text> : null}
					</Box>
					<Box mt={3} pt={2} borderTop="1px dashed" borderColor="slate.300">
						<Box mt={2} mb={1} textAlign="center" fontSize="8px" fontWeight="800" lineHeight="1.45">
							{values.undertakingTitle}
						</Box>
						<Text mt={1} fontSize="7.5px" fontWeight="700">Name of the Package :- {PREVIEW_WORK}</Text>
						<Text fontSize="7.5px" fontWeight="700">Name of Contractor :- {values.contractorName}</Text>
						<Text mt={1} fontSize="7.5px">{fill(values.undertakingBody)}</Text>
						{values.undertakingDeclaration ? <Text mt={1} fontSize="7.5px">{values.undertakingDeclaration}</Text> : null}
						<Flex mt={2} justify="space-between" fontSize="7.5px" fontWeight="700">
							<Box>
								<Text>Date- 21-11-2026</Text>
								{values.place ? <Text>Place- {values.place}</Text> : null}
							</Box>
							<Box textAlign="right" whiteSpace="pre-line">{values.undertakingSignatory}</Box>
						</Flex>
					</Box>
				</PaperPreview>
			)}
		>
			<FormSection title="Letterhead">
				<FormInput label="Company name" isRequired maxLength={120} value={values.companyName} onChange={(event) => setField('companyName', event.target.value)} />
				<FormTextarea label="Registered address" rows={2} maxLength={300} value={values.registeredAddress} onChange={(event) => setField('registeredAddress', event.target.value)} />
				<SimpleGrid columns={{ base: 1, sm: 2 }} spacing={4}>
					<FormInput label="Phone number" maxLength={40} value={values.landline} onChange={(event) => setField('landline', event.target.value)} />
					<FormInput label="Mobile number" maxLength={40} value={values.phone} onChange={(event) => setField('phone', event.target.value)} />
				</SimpleGrid>
				<FormInput label="Company email" type="email" maxLength={120} value={values.email} onChange={(event) => setField('email', event.target.value)} />
				<FormInput label="Reference prefix" isRequired maxLength={80} value={values.refPrefix} helperText="Location OP number, month and RA bill are added automatically, e.g. SCC/PG-BHADRAVATI/INV-GH/ OCT-2026/RA-16" onChange={(event) => setField('refPrefix', event.target.value)} />
			</FormSection>
			<FormSection title="Cover letter body">
				<FormInput label="Recipient title (after To,)" maxLength={120} value={values.recipientTitle} helperText="Printed under To, before the organization address." onChange={(event) => setField('recipientTitle', event.target.value)} />
				<FormInput label="Salutation" maxLength={40} value={values.salutation} onChange={(event) => setField('salutation', event.target.value)} />
				<FormTextarea label="Subject template" isRequired rows={2} maxLength={400} value={values.subjectTemplate} helperText="{raOrdinal}, {workTitle} and {month} are filled from the invoice." onChange={(event) => setField('subjectTemplate', event.target.value)} />
				<FormTextarea label="Intro paragraph" isRequired rows={3} maxLength={600} value={values.introTemplate} helperText="Use {workTitle} and {month}." onChange={(event) => setField('introTemplate', event.target.value)} />
				<FormTextarea label="Enclosed documents" rows={6} maxLength={800} value={values.enclosureList} helperText="One line each. {month} is replaced with the invoice month." onChange={(event) => setField('enclosureList', event.target.value)} />
				<FormInput label="Payment request line" maxLength={200} value={values.paymentRequest} onChange={(event) => setField('paymentRequest', event.target.value)} />
				<FormInput label="Closing" maxLength={60} value={values.closing} onChange={(event) => setField('closing', event.target.value)} />
			</FormSection>
			<FormSection title="Undertaking">
				<FormTextarea label="Undertaking title" isRequired rows={2} maxLength={200} value={values.undertakingTitle} onChange={(event) => setField('undertakingTitle', event.target.value)} />
				<FormInput label="Name of contractor" isRequired maxLength={200} value={values.contractorName} onChange={(event) => setField('contractorName', event.target.value)} />
				<FormTextarea label="Undertaking body" isRequired rows={5} maxLength={1200} value={values.undertakingBody} helperText="Use {month} for the invoice month." onChange={(event) => setField('undertakingBody', event.target.value)} />
				<FormTextarea label="Undertaking declaration" rows={2} maxLength={300} value={values.undertakingDeclaration} onChange={(event) => setField('undertakingDeclaration', event.target.value)} />
				<SimpleGrid columns={{ base: 1, sm: 2 }} spacing={4}>
					<FormInput label="Place" maxLength={80} value={values.place} onChange={(event) => setField('place', event.target.value)} />
					<FormTextarea label="Undertaking signatory lines" rows={2} maxLength={200} value={values.undertakingSignatory} onChange={(event) => setField('undertakingSignatory', event.target.value)} />
				</SimpleGrid>
			</FormSection>
			<FormSection title="Signature">
				<SimpleGrid columns={{ base: 1, sm: 2 }} spacing={4}>
					<FormInput label="Signatory company" maxLength={120} value={values.signatoryCompany} onChange={(event) => setField('signatoryCompany', event.target.value)} />
					<FormInput label="Signatory title" maxLength={60} value={values.signatoryTitle} onChange={(event) => setField('signatoryTitle', event.target.value)} />
				</SimpleGrid>
				<SignatureUploadField value={values.signatureImage} onChange={(url) => setField('signatureImage', url)} />
			</FormSection>
		</DocumentSettingsLayout>
	);
}

export default CoverLetterSettingsPanel;
