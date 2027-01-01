import { ChevronDownIcon, ChevronUpIcon } from '@chakra-ui/icons';
import { Badge, Box, Button, Flex, HStack, Stack, Text, VStack } from '@chakra-ui/react';
import {
	DEFAULT_PACK_DOCUMENT_ORDER,
	parsePackDocumentOrder,
	serializePackDocumentOrder,
	type PackDocumentKey,
} from '../../Organizations/utils/locationDocumentsPack';
import useDocumentSettings from '../hooks/useDocumentSettings';
import DocumentSettingsLayout, { FormSection } from './DocumentSettingsLayout';

const DOC_LABELS: Record<PackDocumentKey, { title: string; formLabel: string }> = {
	cover_letter: { title: 'Cover letter', formLabel: 'RA bill letter' },
	attendance: { title: 'Attendance register', formLabel: 'Form XVI' },
	invoice: { title: 'Client invoice', formLabel: 'Tax invoice' },
	e_invoice: { title: 'E-Invoice', formLabel: 'Uploaded e-invoice' },
	wage_register: { title: 'Wage register', formLabel: 'Form XVII' },
	bank_statement: { title: 'Bank statement', formLabel: 'E-payment pages' },
	epf_ecr: { title: 'EPF ECR', formLabel: 'EPFO return pages' },
	esic: { title: 'ESIC statement', formLabel: 'ESIC contribution pages' },
	payment_confirmation_receipt: { title: 'Payment confirmation receipt', formLabel: 'Payment receipt' },
	pf_provisional_challan: { title: 'PF Provisional Challan', formLabel: 'PF challan' },
	esic_transaction_details: { title: 'ESIC Transaction Details', formLabel: 'ESIC txn details' },
	esic_transaction_details_2: { title: 'ESIC Transaction Details 2', formLabel: 'ESIC txn details 2' },
	extra_documents: { title: 'Extra documents', formLabel: 'Extras' },
};

function GetAllDocumentsSettingsPanel() {
	const settings = useDocumentSettings('get-all-documents', 'Get all documents order saved');
	const { values, setField } = settings;
	const order = parsePackDocumentOrder(values.documentOrder || DEFAULT_PACK_DOCUMENT_ORDER.join(','));

	function move(index: number, direction: -1 | 1) {
		const nextIndex = index + direction;
		if (nextIndex < 0 || nextIndex >= order.length) return;
		const next = [...order];
		const [item] = next.splice(index, 1);
		next.splice(nextIndex, 0, item);
		setField('documentOrder', serializePackDocumentOrder(next));
	}

	return (
		<DocumentSettingsLayout
			icon={<Text as="span" fontSize="sm" fontWeight="800" lineHeight="1">#</Text>}
			title="Get all documents"
			subtitle="Set the PDF pack order for Location → Get all documents. #1 prints first, then #2, and so on."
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
				<Box
					bg="white"
					border="1px solid"
					borderColor="slate.200"
					borderRadius="14px"
					p={4}
					fontSize="xs"
					color="slate.700"
				>
					<Text fontWeight="700" color="slate.500" mb={2} textTransform="uppercase" letterSpacing="0.04em" fontSize="10px">
						Pack order preview
					</Text>
					<VStack align="stretch" spacing={1.5}>
						{order.map((key, index) => (
							<HStack key={key} spacing={2}>
								<Badge colorScheme="brand" borderRadius="md" minW="28px" textAlign="center">
									#{index + 1}
								</Badge>
								<Text noOfLines={1}>{DOC_LABELS[key]?.title || key}</Text>
							</HStack>
						))}
					</VStack>
				</Box>
			)}
		>
			<FormSection title="Document order">
				<Text fontSize="sm" color="slate.500" mb={1}>
					Use the arrows to decide which document comes 1st, 2nd, 3rd… in the downloaded PDF.
				</Text>
				<Stack spacing={2.5}>
					{order.map((key, index) => {
						const meta = DOC_LABELS[key] || { title: key, formLabel: key };
						return (
							<Flex
								key={key}
								align="center"
								justify="space-between"
								gap={3}
								p={3}
								bg="white"
								border="1px solid"
								borderColor="slate.200"
								borderRadius="12px"
							>
								<HStack spacing={3} minW={0}>
									<Badge
										colorScheme="brand"
										variant="solid"
										borderRadius="8px"
										px={2.5}
										py={1}
										fontSize="xs"
										fontFamily="mono"
									>
										#{String(index + 1).padStart(2, '0')}
									</Badge>
									<Box minW={0}>
										<Text fontWeight="700" fontSize="sm" color="slate.900" noOfLines={1}>
											{meta.title}
										</Text>
										<Text fontSize="xs" color="slate.500" noOfLines={1}>
											{meta.formLabel}
										</Text>
									</Box>
								</HStack>
								<HStack spacing={1} flexShrink={0}>
									<Button
										size="sm"
										variant="ghost"
										aria-label={`Move ${meta.title} up`}
										isDisabled={index === 0}
										onClick={() => move(index, -1)}
									>
										<ChevronUpIcon boxSize={5} />
									</Button>
									<Button
										size="sm"
										variant="ghost"
										aria-label={`Move ${meta.title} down`}
										isDisabled={index === order.length - 1}
										onClick={() => move(index, 1)}
									>
										<ChevronDownIcon boxSize={5} />
									</Button>
								</HStack>
							</Flex>
						);
					})}
				</Stack>
			</FormSection>
		</DocumentSettingsLayout>
	);
}

export default GetAllDocumentsSettingsPanel;
