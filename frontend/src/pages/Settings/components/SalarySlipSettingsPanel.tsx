import { Box, Grid, GridItem, Image, SimpleGrid, Text, VStack } from '@chakra-ui/react';
import { FormInput, FormTextarea } from '../../../components/ui';
import { wageIssueDate } from '../../Payroll/utils/salarySlipPdf';
import useDocumentSettings from '../hooks/useDocumentSettings';
import DocumentSettingsLayout, { FormSection, PaperPreview } from './DocumentSettingsLayout';
import SignatureUploadField from './SignatureUploadField';

const cellBorder = '1px solid #1a1a1a';

const previewCellProps = {
	px: 1.5,
	py: 0.5,
	fontSize: '7.5px',
	lineHeight: '1.25',
	borderBottom: cellBorder,
	borderRight: cellBorder,
	minW: 0,
	wordBreak: 'break-word' as const,
};

function SalarySlipSettingsPanel() {
	const settings = useDocumentSettings('salary-slip', 'Salary slip settings saved');
	const { values, setField } = settings;

	const headerLines = [
		{ text: values.annexure, underline: true },
		{ text: values.statutoryHeading, underline: false },
		{ text: values.formNumber, underline: false },
		{ text: values.ruleReference, underline: false },
		{ text: values.title || 'Format for wages slip', underline: false },
	].filter((line) => line.text.trim());

	return (
		<DocumentSettingsLayout
			icon={<Text as="span" fontSize="lg" fontWeight="800" lineHeight="1">₹</Text>}
			title="Salary slip"
			subtitle="Header and signature printed on every FORM-VIII-C wage slip. Amounts come from payroll."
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
				<PaperPreview label="Live preview" fontFamily="body">
					<Box px={1} py={1}>
						<Grid
							templateColumns="18px 23% 1fr 1fr 1fr 1fr 1fr"
							borderTop={cellBorder}
							borderLeft={cellBorder}
							color="#1a1a1a"
						>
							{headerLines.map((line, index) => (
								<GridItem
									key={`${index}-${line.text}`}
									colSpan={7}
									{...previewCellProps}
									textAlign="center"
									fontSize={index === 0 ? '8px' : '7.5px'}
									textDecoration={line.underline ? 'underline' : undefined}
								>
									{line.text}
								</GridItem>
							))}

							<GridItem colSpan={3} {...previewCellProps}>Date of issue: {wageIssueDate()}</GridItem>
							<GridItem colSpan={4} {...previewCellProps}>Wage Period :- November-2026</GridItem>

							<GridItem colSpan={5} {...previewCellProps} fontWeight="700">
								Name of the Establishment: {values.companyName || 'Company name'}
							</GridItem>
							<GridItem colSpan={2} {...previewCellProps} />

							<GridItem colSpan={5} {...previewCellProps} fontWeight="700">
								Address: {values.address.replace(/\s*\n\s*/g, ' ').trim()}
							</GridItem>
							<GridItem colSpan={2} {...previewCellProps} fontWeight="700">
								{values.phone.trim() ? `Ph- ${values.phone.trim()}` : ''}
							</GridItem>

							<GridItem {...previewCellProps} textAlign="center">1.</GridItem>
							<GridItem {...previewCellProps}>Name of the Employee:</GridItem>
							<GridItem colSpan={2} {...previewCellProps}>PRALAD CHETTRI</GridItem>
							<GridItem {...previewCellProps}>3. UAN NO.</GridItem>
							<GridItem colSpan={2} {...previewCellProps} />

							<GridItem {...previewCellProps} textAlign="center">2.</GridItem>
							<GridItem {...previewCellProps}>Father&apos;s/Mother&apos;s/Spouse&apos;s Name:</GridItem>
							<GridItem colSpan={2} {...previewCellProps} />
							<GridItem {...previewCellProps}>4. ESIC NO.</GridItem>
							<GridItem colSpan={2} {...previewCellProps} />

							<GridItem {...previewCellProps} textAlign="center">5</GridItem>
							<GridItem {...previewCellProps}>Designation:</GridItem>
							<GridItem colSpan={2} {...previewCellProps}>MALI</GridItem>
							<GridItem {...previewCellProps}>Category-</GridItem>
							<GridItem colSpan={2} {...previewCellProps}>Skilled</GridItem>

							<GridItem {...previewCellProps} textAlign="center">6</GridItem>
							<GridItem {...previewCellProps}>Bank Account Number:</GridItem>
							<GridItem colSpan={2} {...previewCellProps}>A/C-</GridItem>
							<GridItem {...previewCellProps}>IFSC CODE :-</GridItem>
							<GridItem colSpan={2} {...previewCellProps} />

							<GridItem {...previewCellProps} textAlign="center">7</GridItem>
							<GridItem {...previewCellProps}>Total attendance/unit of work done:</GridItem>
							<GridItem {...previewCellProps} textAlign="center">26</GridItem>
							<GridItem {...previewCellProps} textAlign="center">885.2</GridItem>
							<GridItem {...previewCellProps}>Bank Name :-</GridItem>
							<GridItem colSpan={2} {...previewCellProps} />

							<GridItem rowSpan={2} {...previewCellProps} textAlign="center" display="flex" alignItems="center" justifyContent="center">8</GridItem>
							<GridItem rowSpan={2} {...previewCellProps} display="flex" alignItems="center">Rate of wages payable</GridItem>
							<GridItem {...previewCellProps} textAlign="center">BASIC+ DA</GridItem>
							<GridItem {...previewCellProps} textAlign="center">Bonus</GridItem>
							<GridItem {...previewCellProps} textAlign="center">Washing Allowance</GridItem>
							<GridItem {...previewCellProps} textAlign="center">Other allowances</GridItem>
							<GridItem {...previewCellProps} textAlign="center">Gross Wages Payable</GridItem>

							<GridItem {...previewCellProps} textAlign="center">23015.2</GridItem>
							<GridItem {...previewCellProps} textAlign="center">1917</GridItem>
							<GridItem {...previewCellProps} textAlign="center">175</GridItem>
							<GridItem {...previewCellProps} textAlign="center">0</GridItem>
							<GridItem {...previewCellProps} textAlign="center">25107.2</GridItem>

							<GridItem {...previewCellProps} textAlign="center">9</GridItem>
							<GridItem rowSpan={2} {...previewCellProps} display="flex" alignItems="center">Total deductions</GridItem>
							<GridItem {...previewCellProps} textAlign="center">EPF</GridItem>
							<GridItem {...previewCellProps} textAlign="center">ESIC</GridItem>
							<GridItem {...previewCellProps} textAlign="center">Income Tax</GridItem>
							<GridItem {...previewCellProps} textAlign="center">Others Deduction</GridItem>
							<GridItem {...previewCellProps} textAlign="center">Total Deduction</GridItem>

							<GridItem {...previewCellProps} textAlign="center">10</GridItem>
							<GridItem {...previewCellProps} textAlign="center">2762</GridItem>
							<GridItem {...previewCellProps} textAlign="center">158</GridItem>
							<GridItem {...previewCellProps} textAlign="center">0</GridItem>
							<GridItem {...previewCellProps} textAlign="center">0</GridItem>
							<GridItem {...previewCellProps} textAlign="center">2920</GridItem>

							<GridItem {...previewCellProps} textAlign="center">11</GridItem>
							<GridItem {...previewCellProps}>Net wages paid</GridItem>
							<GridItem colSpan={4} {...previewCellProps} textAlign="center">
								Rs. Twenty Two Thousand One Hundred Eighty Seven Rupees Only
							</GridItem>
							<GridItem {...previewCellProps} textAlign="center">22187</GridItem>
						</Grid>

						<Box mt={values.signatureImage ? 2 : 5} display="flex" justifyContent="flex-end">
							<VStack spacing={0.5} align="center" fontSize="8px">
								{values.signatureImage ? <Image src={values.signatureImage} alt="Signature" maxH="26px" maxW="90px" objectFit="contain" /> : null}
								<Text>{values.signatoryLabel.trim() || '*Employer/Pay-in-charge signature'}</Text>
							</VStack>
						</Box>
					</Box>
				</PaperPreview>
			)}
		>
			<FormSection title="Header">
				<FormInput
					label="Annexure label"
					maxLength={40}
					value={values.annexure}
					helperText="Top centered underlined line, e.g. Annexure-III"
					onChange={(event) => setField('annexure', event.target.value)}
				/>
				<FormInput
					label="Statutory heading"
					maxLength={160}
					value={values.statutoryHeading}
					helperText="Shown below the annexure label."
					onChange={(event) => setField('statutoryHeading', event.target.value)}
				/>
				<SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
					<FormInput
						label="Form number"
						maxLength={40}
						value={values.formNumber}
						helperText="e.g. FORM-VIII-C"
						onChange={(event) => setField('formNumber', event.target.value)}
					/>
					<FormInput
						label="Rule reference"
						maxLength={60}
						value={values.ruleReference}
						helperText="e.g. (See rule 156)"
						onChange={(event) => setField('ruleReference', event.target.value)}
					/>
				</SimpleGrid>
				<FormInput
					label="Slip title"
					isRequired
					maxLength={60}
					value={values.title}
					helperText="e.g. Format for wages slip"
					onChange={(event) => setField('title', event.target.value)}
				/>
				<FormInput
					label="Company name"
					isRequired
					maxLength={120}
					value={values.companyName}
					onChange={(event) => setField('companyName', event.target.value)}
				/>
				<FormTextarea
					label="Address"
					maxLength={250}
					rows={2}
					value={values.address}
					helperText="Printed in the establishment address row."
					onChange={(event) => setField('address', event.target.value)}
				/>
				<FormInput
					label="Phone number"
					maxLength={40}
					value={values.phone}
					helperText="Printed next to the address, e.g. +91-2952-297415"
					onChange={(event) => setField('phone', event.target.value)}
				/>
			</FormSection>
			<FormSection title="Amounts">
				<Text fontSize="sm" color="slate.500">
					BASIC+ DA is the employee&apos;s daily salary (or Basic + DA) × paid days. Bonus, EPF and ESIC rates come from the wage register settings, so slips match the register. Overtime is included in Other allowances.
				</Text>
				<FormInput
					label="Washing allowance rate (%)"
					inputMode="decimal"
					maxLength={10}
					value={values.washingAllowanceRate}
					helperText="Percentage of BASIC+ DA. Use 0 for no washing allowance."
					onChange={(event) => setField('washingAllowanceRate', event.target.value)}
				/>
			</FormSection>
			<FormSection title="Signature">
				<FormInput
					label="Signatory label"
					maxLength={60}
					value={values.signatoryLabel}
					helperText="Printed below the signature area, e.g. *Employer/Pay-in-charge signature"
					onChange={(event) => setField('signatoryLabel', event.target.value)}
				/>
				<SignatureUploadField value={values.signatureImage} onChange={(url) => setField('signatureImage', url)} />
			</FormSection>
		</DocumentSettingsLayout>
	);
}

export default SalarySlipSettingsPanel;
