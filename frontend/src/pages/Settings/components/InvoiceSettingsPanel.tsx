import { Box, Flex, FormControl, FormHelperText, FormLabel, Image, Select, SimpleGrid, Text } from '@chakra-ui/react';
import { FormInput, FormTextarea } from '../../../components/ui';
import { LABOUR_QTY_OPTIONS } from '../../../services/invoiceService';
import useDocumentSettings from '../hooks/useDocumentSettings';
import DocumentSettingsLayout, { FormSection, PaperPreview } from './DocumentSettingsLayout';
import RateHistoryList from './RateHistoryList';
import SignatureUploadField from './SignatureUploadField';

function InvoiceSettingsPanel() {
	const settings = useDocumentSettings('invoice', 'Invoice settings saved');
	const { values, setField } = settings;
	const addressLines = (values.registeredAddress || '').split('\n').map((line) => line.trim()).filter(Boolean);

	return (
		<DocumentSettingsLayout
			icon={<Text as="span" fontSize="sm" fontWeight="800" lineHeight="1">🧾</Text>}
			title="Invoice breakup"
			subtitle="Client invoice made from each location's Invoice tab. Contract details and rates are set per location."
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
				<PaperPreview label="Live preview" fontFamily="Arial, Helvetica, sans-serif">
					<Text textAlign="center" fontWeight="800" fontSize="md" lineHeight="1.2">{values.companyName || 'Company name'}</Text>
					<Box textAlign="center" fontSize="8.5px" mt={1}>
						{addressLines.map((line, index) => (
							<Text key={`${line}-${index}`}>
								{index === 0 ? `Registered address:-${line}` : line}
								{index === addressLines.length - 1 && values.phone.trim() ? ` Mob-${values.phone.trim()}` : ''}
							</Text>
						))}
						{addressLines.length === 0 && values.phone.trim() ? <Text>Mob-{values.phone.trim()}</Text> : null}
						{values.email.trim() ? <Text fontSize="9px">Mail to:- {values.email.trim()}</Text> : null}
					</Box>
					<Box mt={1.5} borderTop="2px solid" borderColor="#1a1a1a" />
					<Box mt="1px" borderTop="1px solid" borderColor="#1a1a1a" />
					<Text mt={2} textAlign="center" fontWeight="800" fontSize="sm" textDecoration="underline">{values.title || 'INVOICE BREAKUP'}</Text>
					<Text mt={1} textAlign="center" fontWeight="700" fontSize="8.5px" textDecoration="underline">
						Invoice No. {values.invoicePrefix}/26/{String(values.startNumber || '1').padStart(2, '0')} Dated-16-10-2026 ( RA BILL NO.- 12 )
					</Text>
					<Text mt={2} fontWeight="700" fontSize="8.5px">
						Name of Party :- {values.partyName}{values.vendorCode ? ` Vendor Code:- ${values.vendorCode}` : ''}
					</Text>
					<Text mt={1} fontWeight="700" fontSize="8.5px">NAME OF WORK :- AMC Contract for Horticulture work at …</Text>
					<Box mt={2} h="60px" border="1px solid" borderColor="#1a1a1a" display="grid" placeItems="center" fontSize="8px" color="slate.500">
						Lines and totals from the location
					</Box>
					<Flex mt={2} justify="flex-end">
						<Box textAlign="right" fontSize="8.5px">
							<Text>{values.signatoryCompany}</Text>
							<Flex h="34px" justify="flex-end" align="center">
								{values.signatureImage ? <Image src={values.signatureImage} alt="Signature" maxH="32px" maxW="90px" objectFit="contain" /> : null}
							</Flex>
							<Text>{values.signatoryTitle}</Text>
						</Box>
					</Flex>
				</PaperPreview>
			)}
		>
			<FormSection title="Letterhead">
				<FormInput
					label="Company name"
					isRequired
					maxLength={120}
					value={values.companyName}
					onChange={(event) => setField('companyName', event.target.value)}
				/>
				<FormTextarea
					label="Registered address"
					maxLength={300}
					rows={3}
					value={values.registeredAddress}
					helperText="Each line prints as its own line. The mobile number is added to the last line."
					onChange={(event) => setField('registeredAddress', event.target.value)}
				/>
				<SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
					<FormInput label="Mobile number" maxLength={40} value={values.phone} onChange={(event) => setField('phone', event.target.value)} />
					<FormInput label="Company email" type="email" maxLength={120} value={values.email} onChange={(event) => setField('email', event.target.value)} />
				</SimpleGrid>
			</FormSection>
			<FormSection title="Header">
				<FormInput label="Invoice title" isRequired maxLength={60} value={values.title} onChange={(event) => setField('title', event.target.value)} />
				<FormInput label="Name of party" isRequired maxLength={200} value={values.partyName} onChange={(event) => setField('partyName', event.target.value)} />
				<SimpleGrid columns={{ base: 1, sm: 3 }} spacing={4}>
					<FormInput label="Vendor code" maxLength={40} value={values.vendorCode} helperText="A location can override it." onChange={(event) => setField('vendorCode', event.target.value)} />
					<FormInput label="Invoice prefix" isRequired maxLength={30} value={values.invoicePrefix} helperText="e.g. AMC → AMC/26-27/01 (Indian financial year April–March)." onChange={(event) => setField('invoicePrefix', event.target.value)} />
					<FormInput label="First number of the year" type="number" min={1} maxLength={8} value={values.startNumber} helperText="Fallback only. Prefer First invoice no. in each location’s Invoice setup — that seed +1s per bill in the financial year." onChange={(event) => setField('startNumber', event.target.value)} />
				</SimpleGrid>
			</FormSection>
			<FormSection title="Rate calculation">
				<Text fontSize="xs" color="slate.500">
					Wages + EPF + ESIC + bonus, then contractor profit on that base, then service charge on the lot. Month lines use daily wage × paid days in a month.
					Each location picks its table format in Invoice setup (itemised, statutory-in-description, or all-inclusive).
				</Text>
				<SimpleGrid columns={{ base: 1, sm: 3 }} spacing={4}>
					<FormInput label="EPF / EDLI (%)" type="number" min={0} max={100} step="0.01" value={values.epfRate} onChange={(event) => setField('epfRate', event.target.value)} />
					<FormInput label="EPF wage ceiling per month" type="number" min={0} step="1" value={values.epfWageCeiling} helperText="e.g. 15000. 0 = no ceiling." onChange={(event) => setField('epfWageCeiling', event.target.value)} />
					<FormInput label="ESIC (%)" type="number" min={0} max={100} step="0.01" value={values.esicRate} onChange={(event) => setField('esicRate', event.target.value)} />
					<FormInput label="ESIC wage ceiling per month" type="number" min={0} step="1" value={values.esicWageCeiling} helperText="e.g. 21000. 0 = no ceiling." onChange={(event) => setField('esicWageCeiling', event.target.value)} />
					<FormInput label="Bonus (%)" type="number" min={0} max={100} step="0.01" value={values.bonusRate} onChange={(event) => setField('bonusRate', event.target.value)} />
					<FormInput label="Bonus wage ceiling per month" type="number" min={0} step="1" value={values.bonusWageCeiling} helperText="e.g. 21000. 0 = no ceiling." onChange={(event) => setField('bonusWageCeiling', event.target.value)} />
					<FormInput label="Contractor profit (%)" type="number" min={0} max={100} step="0.001" value={values.contractorProfitRate} helperText="On wages + EPF + ESIC + bonus. Default 6.5%. Up to 3 decimal places." onChange={(event) => setField('contractorProfitRate', event.target.value)} />
					<FormInput label="Service charge (%)" type="number" min={0} max={100} step="0.001" value={values.serviceChargeRate} helperText="On wages + EPF + ESIC + bonus + contractor profit. Use 0 to turn off (no service line on the invoice). Default 3.26%." onChange={(event) => setField('serviceChargeRate', event.target.value)} />
					<FormInput label="Relieving charge (% of rate)" type="number" min={0} max={100} step="0.0001" value={values.relievingRate} helperText="16.6667 = one sixth" onChange={(event) => setField('relievingRate', event.target.value)} />
					<FormInput label="Paid days in a month" type="number" min={1} max={31} value={values.monthDays} onChange={(event) => setField('monthDays', event.target.value)} />
				</SimpleGrid>
				<FormControl>
					<FormLabel fontSize="sm">Default labour quantity type</FormLabel>
					<Select bg="white" value={values.labourQtyType} onChange={(event) => setField('labourQtyType', event.target.value)}>
						{LABOUR_QTY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
					</Select>
					<FormHelperText>
						{LABOUR_QTY_OPTIONS.find((option) => option.value === values.labourQtyType)?.hint(values.monthDays || '26')} Each location can choose its own in Invoice setup.
					</FormHelperText>
				</FormControl>
				<FormInput
					label="Rates effective from (month)"
					type="month"
					value={values.ratesEffectiveFrom}
					helperText="When you change the % or paid days above, invoices from this month on use the new values. Older months keep the values that were valid then. Leave as is to start from the current month."
					onChange={(event) => setField('ratesEffectiveFrom', event.target.value)}
				/>
				<RateHistoryList
					history={settings.rateHistory}
					describe={(old) => `EPF ${old.epfRate}%${Number(old.epfWageCeiling) ? ` (ceiling ${old.epfWageCeiling})` : ''} · ESIC ${old.esicRate}%${Number(old.esicWageCeiling) ? ` (ceiling ${old.esicWageCeiling})` : ''} · Bonus ${old.bonusRate}%${Number(old.bonusWageCeiling) ? ` (ceiling ${old.bonusWageCeiling})` : ''} · Contractor profit ${old.contractorProfitRate || old.overheadRate || '0'}% · Service ${old.serviceChargeRate}% · Relieving ${old.relievingRate}% · ${old.monthDays} days`}
				/>
			</FormSection>
			<FormSection title="Signature">
				<SimpleGrid columns={{ base: 1, sm: 2 }} spacing={4}>
					<FormInput label="Company line" maxLength={120} value={values.signatoryCompany} onChange={(event) => setField('signatoryCompany', event.target.value)} />
					<FormInput label="Signatory title" maxLength={60} value={values.signatoryTitle} onChange={(event) => setField('signatoryTitle', event.target.value)} />
				</SimpleGrid>
				<SignatureUploadField value={values.signatureImage} onChange={(url) => setField('signatureImage', url)} />
			</FormSection>
		</DocumentSettingsLayout>
	);
}

export default InvoiceSettingsPanel;
