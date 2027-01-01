import { CalendarIcon, CheckIcon, DownloadIcon } from '@chakra-ui/icons';
import {
	Alert,
	AlertIcon,
	Badge,
	Box,
	Button,
	Flex,
	HStack,
	SimpleGrid,
	Stack,
	Switch,
	Text,
	useToast,
} from '@chakra-ui/react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
	ActionButton,
	ContentCard,
	FileIcon,
	FilterBar,
	FilterField,
	FilterInput,
	FolderIcon,
	PeopleIcon,
	PrintIcon,
	WalletIcon,
} from '../../../components/ui';
import { EmptyDocumentError } from '../../../components/assistant/assistantDocuments';
import { ApiError } from '../../../services/api';
import {
	fetchBankStatementCloneBlob,
	listBankStatementTransactions,
	listStatutoryDocuments,
	type StatutoryDocType,
} from '../../../services/statutoryDocumentService';
import { loadDocumentSettings } from '../../../services/settingsService';
import { downloadBlob, type PdfAction } from '../../../utils/pdfOutput';
import {
	DEFAULT_PACK_DOCUMENT_ORDER,
	downloadLocationDocumentsPack,
	parsePackDocumentOrder,
	type PackDocumentKey,
	type PackStepStatus,
} from '../utils/locationDocumentsPack';
import DocumentPackPipelineModal from './DocumentPackPipelineModal';

type LocationGetAllDocumentsPageProps = {
	organizationId: string;
	locationId: string;
	locationName?: string;
	locationOpNumber?: string;
	/** Location work name used in cover letter subject / undertaking. */
	locationWorkName?: string;
};

type DocKey = PackDocumentKey;

type DocOption = {
	key: DocKey;
	title: string;
	formLabel: string;
	description: string;
	icon: ReactNode;
};

const DOCUMENTS: DocOption[] = [
	{
		key: 'cover_letter',
		title: 'Cover letter',
		formLabel: 'RA bill letter',
		description: 'Cover letter and labour-payment undertaking for the PDF pack.',
		icon: <FileIcon boxSize={5} />,
	},
	{
		key: 'attendance',
		title: 'Attendance register',
		formLabel: 'Form XVI',
		description: 'Monthly attendance muster for all employees at this location.',
		icon: <PeopleIcon boxSize={5} />,
	},
	{
		key: 'invoice',
		title: 'Client invoice',
		formLabel: 'Tax invoice',
		description: 'Client invoice PDF — auto-saved for the month if not saved yet.',
		icon: <FileIcon boxSize={5} />,
	},
	{
		key: 'e_invoice',
		title: 'E-Invoice',
		formLabel: 'Uploaded e-invoice',
		description: 'Location-specific E-Invoice PDF uploaded from the E-Invoice tab for this month.',
		icon: <FileIcon boxSize={5} />,
	},
	{
		key: 'wage_register',
		title: 'Wage register',
		formLabel: 'Form XVII',
		description: 'Register of wages with EPF, ESI and net payment.',
		icon: <FolderIcon boxSize={5} />,
	},
	{
		key: 'bank_statement',
		title: 'Bank statement',
		formLabel: 'E-payment pages',
		description: 'Pages from the global bank statement upload that mention this location’s employees.',
		icon: <WalletIcon boxSize={5} />,
	},
	{
		key: 'epf_ecr',
		title: 'EPF ECR',
		formLabel: 'EPFO return pages',
		description: 'ECR pages matched by employee UAN from Statutory PDFs upload.',
		icon: <FolderIcon boxSize={5} />,
	},
	{
		key: 'esic',
		title: 'ESIC statement',
		formLabel: 'ESIC contribution pages',
		description: 'ESIC pages matched by employee IP / ESIC number from Statutory PDFs upload.',
		icon: <FileIcon boxSize={5} />,
	},
	{
		key: 'payment_confirmation_receipt',
		title: 'Payment confirmation receipt',
		formLabel: 'Payment receipt',
		description: 'Global monthly receipt from Statutory PDFs — same file for every location.',
		icon: <WalletIcon boxSize={5} />,
	},
	{
		key: 'pf_provisional_challan',
		title: 'PF Provisional Challan',
		formLabel: 'PF challan',
		description: 'Global monthly PF provisional challan from Statutory PDFs — same file for every location.',
		icon: <FolderIcon boxSize={5} />,
	},
	{
		key: 'esic_transaction_details',
		title: 'ESIC Transaction Details',
		formLabel: 'ESIC txn details',
		description: 'ESIC transaction receipt whose employer code matches this location. Either upload slot is checked.',
		icon: <FileIcon boxSize={5} />,
	},
	{
		key: 'esic_transaction_details_2',
		title: 'ESIC Transaction Details 2',
		formLabel: 'ESIC txn details 2',
		description: 'Second ESIC transaction upload. The matching employer-code receipt is attached once.',
		icon: <FileIcon boxSize={5} />,
	},
	{
		key: 'extra_documents',
		title: 'Extra documents',
		formLabel: 'Extras',
		description: 'Optional extra PDFs from Statutory PDFs — included for every location when uploaded.',
		icon: <FileIcon boxSize={5} />,
	},
];

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function monthValue(date: Date) {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function previousMonth() {
	const today = new Date();
	return monthValue(new Date(today.getFullYear(), today.getMonth() - 1, 1));
}

function monthLabel(month: string) {
	const [year, number] = month.split('-').map(Number);
	if (!year || !number) return month;
	return `${MONTH_NAMES[number - 1] ?? ''} ${year}`;
}

function monthsBetween(from: string, to: string): string[] {
	if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to)) return [];
	const start = new Date(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, 1);
	const end = new Date(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, 1);
	if (start > end) return [];
	const months: string[] = [];
	const cursor = new Date(start);
	while (cursor <= end) {
		months.push(monthValue(cursor));
		cursor.setMonth(cursor.getMonth() + 1);
	}
	return months;
}

function errorMessage(error: unknown, fallback: string) {
	if (error instanceof EmptyDocumentError) return error.message;
	if (error instanceof ApiError) return error.message;
	if (error instanceof Error && error.message.trim()) return error.message;
	return fallback;
}

function LocationGetAllDocumentsPage({
	organizationId,
	locationId,
	locationName,
	locationOpNumber,
	locationWorkName,
}: LocationGetAllDocumentsPageProps) {
	const toast = useToast();
	const maxMonth = monthValue(new Date());
	const [rangeMode, setRangeMode] = useState<'single' | 'range'>('single');
	const [month, setMonth] = useState(previousMonth);
	const [fromMonth, setFromMonth] = useState(previousMonth);
	const [toMonth, setToMonth] = useState(previousMonth);
	const [enabled, setEnabled] = useState<Record<DocKey, boolean>>({
		cover_letter: true,
		attendance: true,
		invoice: true,
		e_invoice: true,
		wage_register: true,
		bank_statement: true,
		epf_ecr: true,
		esic: true,
		payment_confirmation_receipt: true,
		pf_provisional_challan: true,
		esic_transaction_details: true,
		esic_transaction_details_2: true,
		extra_documents: true,
	});
	const [isDownloading, setIsDownloading] = useState(false);
	const [isDownloadingClone, setIsDownloadingClone] = useState(false);
	const [busyAction, setBusyAction] = useState<'download' | 'print' | null>(null);
	const [progress, setProgress] = useState('');
	const [stepStatuses, setStepStatuses] = useState<Partial<Record<PackDocumentKey, PackStepStatus>>>({});
	const [activeStepKey, setActiveStepKey] = useState<PackDocumentKey | null>(null);
	const [statutoryReady, setStatutoryReady] = useState<Partial<Record<StatutoryDocType, boolean>>>({});
	const [bankCloneCount, setBankCloneCount] = useState(0);
	const [documentOrder, setDocumentOrder] = useState<PackDocumentKey[]>(DEFAULT_PACK_DOCUMENT_ORDER);

	const orderedDocuments = useMemo(() => {
		const byKey = new Map(DOCUMENTS.map((doc) => [doc.key, doc]));
		return documentOrder
			.map((key) => byKey.get(key))
			.filter((doc): doc is DocOption => Boolean(doc));
	}, [documentOrder]);

	const selectedDocs = useMemo(
		() => orderedDocuments.filter((doc) => enabled[doc.key]),
		[orderedDocuments, enabled],
	);
	const selectedMonths = useMemo(
		() => (rangeMode === 'single' ? (month ? [month] : []) : monthsBetween(fromMonth, toMonth)),
		[rangeMode, month, fromMonth, toMonth],
	);

	useEffect(() => {
		let cancelled = false;
		void loadDocumentSettings('get-all-documents')
			.then((settings) => {
				if (cancelled) return;
				setDocumentOrder(parsePackDocumentOrder(settings.documentOrder));
			})
			.catch(() => {
				if (!cancelled) setDocumentOrder(DEFAULT_PACK_DOCUMENT_ORDER);
			});
		return () => {
			cancelled = true;
		};
	}, []);

	useEffect(() => {
		let cancelled = false;
		const statutoryMonth = rangeMode === 'single' ? month : fromMonth;
		setStatutoryReady({});
		setBankCloneCount(0);
		if (!statutoryMonth || !organizationId || !locationId) {
			return undefined;
		}
		void Promise.all([
			listStatutoryDocuments({ month: statutoryMonth, organizationId, locationId }),
			listBankStatementTransactions({ month: statutoryMonth, locationId, status: 'EXACT_MATCH' }).catch(() => null),
		])
			.then(([result, bankTx]) => {
				if (cancelled) return;
				const ready: Partial<Record<StatutoryDocType, boolean>> = {
					bank_statement: false,
					epf_ecr: false,
					esic: false,
					payment_confirmation_receipt: false,
					pf_provisional_challan: false,
					esic_transaction_details: false,
					esic_transaction_details_2: false,
					extra_documents: false,
					e_invoice: false,
				};
				for (const row of result.documents) {
					if (row.month === statutoryMonth) ready[row.docType] = true;
				}
				// Global docs are stored as month sources (not per-location splits).
				for (const row of result.sources) {
					if (
						row.month === statutoryMonth
						&& (
							row.docType === 'payment_confirmation_receipt'
							|| row.docType === 'pf_provisional_challan'
							|| row.docType === 'extra_documents'
						)
					) {
						ready[row.docType] = true;
					}
				}
				// Transaction slots can be swapped. Ready only when this location's ESIC employer code matches.
				if (result.esicTransactionMatch?.ready) {
					ready.esic_transaction_details = true;
					ready.esic_transaction_details_2 = true;
				}
				const cloneCount = bankTx?.summary.exactMatch || 0;
				if (cloneCount > 0) ready.bank_statement = true;
				setStatutoryReady(ready);
				setBankCloneCount(cloneCount);
			})
			.catch(() => {
				if (!cancelled) {
					setStatutoryReady({});
					setBankCloneCount(0);
				}
			});
		return () => {
			cancelled = true;
		};
	}, [rangeMode, month, fromMonth, organizationId, locationId]);

	const periodText = useMemo(() => {
		if (!selectedMonths.length) return 'Choose a month';
		if (selectedMonths.length === 1) return monthLabel(selectedMonths[0]);
		return `${monthLabel(selectedMonths[0])} → ${monthLabel(selectedMonths[selectedMonths.length - 1])}`;
	}, [selectedMonths]);

	const canExport = selectedDocs.length > 0 && selectedMonths.length > 0 && !isDownloading;

	function toggleDoc(key: DocKey) {
		setEnabled((current) => ({ ...current, [key]: !current[key] }));
	}

	async function downloadClonedBankStatement() {
		const targetMonth = rangeMode === 'single' ? month : fromMonth;
		if (!targetMonth || isDownloadingClone) return;
		setIsDownloadingClone(true);
		try {
			const safeLoc = (locationName || 'location').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'location';
			const fileName = `bank-statement-clone-${targetMonth}-${safeLoc}.pdf`;
			const blob = await fetchBankStatementCloneBlob({
				organizationId,
				locationId,
				month: targetMonth,
				fileName,
			});
			downloadBlob(blob, fileName);
			toast({
				title: 'Cloned Bank Statement downloaded',
				description: `${fileName} (${bankCloneCount} confirmed entries from DB)`,
				status: 'success',
				position: 'top',
			});
		} catch (error) {
			toast({
				title: errorMessage(error, 'Unable to generate cloned bank statement PDF.'),
				status: 'error',
				position: 'top',
			});
		} finally {
			setIsDownloadingClone(false);
		}
	}

	async function exportAll(action: Extract<PdfAction, 'download' | 'print'>) {
		if (!canExport) return;
		setIsDownloading(true);
		setBusyAction(action);
		const initialStatuses: Partial<Record<PackDocumentKey, PackStepStatus>> = {};
		for (const doc of selectedDocs) initialStatuses[doc.key] = 'pending';
		setStepStatuses(initialStatuses);
		setActiveStepKey(selectedDocs[0]?.key || null);
		try {
			const result = await downloadLocationDocumentsPack({
				organizationId,
				locationId,
				locationName,
				locationOpNumber,
				locationWorkName: locationWorkName || locationName,
				months: selectedMonths,
				documents: selectedDocs.map((doc) => doc.key),
				action,
				onProgress: setProgress,
				onStep: ({ key, status }) => {
					setStepStatuses((current) => ({ ...current, [key]: status }));
					if (status === 'processing') setActiveStepKey(key);
				},
			});

			if (result.downloaded === 0) {
				toast({
					title: 'No documents available',
					description: result.skipped.length
						? result.skipped.slice(0, 4).join(' · ')
						: `Nothing could be ${action === 'print' ? 'printed' : 'downloaded'} for this period.`,
					status: 'warning',
					position: 'top',
				});
			} else {
				toast({
					title: action === 'print'
						? `Print ready · ${result.downloaded} document${result.downloaded === 1 ? '' : 's'}`
						: `${result.downloaded} document${result.downloaded === 1 ? '' : 's'} in one PDF`,
					description: result.skipped.length
						? `${result.fileName} · Skipped: ${result.skipped.slice(0, 3).join(', ')}${result.skipped.length > 3 ? '…' : ''}`
						: result.fileName || periodText,
					status: 'success',
					position: 'top',
				});
			}
		} catch (error) {
			toast({
				title: errorMessage(error, action === 'print' ? 'Unable to print documents.' : 'Unable to download documents.'),
				status: 'error',
				position: 'top',
			});
		} finally {
			setIsDownloading(false);
			setBusyAction(null);
			setProgress('');
			setActiveStepKey(null);
		}
	}

	return (
		<Stack spacing={5}>
			<ContentCard
				icon={<FolderIcon boxSize={5} />}
				title="Get all documents"
				subtitle="Cover letter, attendance, invoice, e-invoice, wage register, bank statement, EPF ECR and ESIC for this location"
				actions={(
					<HStack spacing={2}>
						<ActionButton
							size="sm"
							tone="neutral"
							bg="white"
							color="slate.700"
							leftIcon={<PrintIcon boxSize={3.5} />}
							isDisabled={!canExport}
							isLoading={busyAction === 'print'}
							loadingText={progress || 'Printing'}
							onClick={() => void exportAll('print')}
						>
							Print
						</ActionButton>
						<ActionButton
							size="sm"
							leftIcon={<DownloadIcon />}
							isDisabled={!canExport}
							isLoading={busyAction === 'download'}
							loadingText={progress || 'Downloading'}
							onClick={() => void exportAll('download')}
						>
							Download
						</ActionButton>
					</HStack>
				)}
				toolbar={(
					<FilterBar variant="inset">
						<FilterField label="Period" flex={{ base: '1 1 100%', md: '0 0 auto' }}>
							<HStack spacing={1} p={1} h="40px" bg="white" border="1px solid" borderColor="slate.200" borderRadius="10px">
								{(
									[
										{ label: 'Particular month', value: 'single' as const },
										{ label: 'From – to', value: 'range' as const },
									]
								).map((preset) => {
									const isActive = rangeMode === preset.value;
									return (
										<Button
											key={preset.value}
											size="xs"
											h="30px"
											px={3}
											borderRadius="8px"
											fontWeight="600"
											variant="ghost"
											bg={isActive ? 'brand.500' : 'transparent'}
											color={isActive ? 'white' : 'slate.600'}
											_hover={{ bg: isActive ? 'brand.600' : 'slate.100' }}
											onClick={() => setRangeMode(preset.value)}
										>
											{preset.label}
										</Button>
									);
								})}
							</HStack>
						</FilterField>
						{rangeMode === 'single' ? (
							<FilterField label="Month" flex={{ base: '1 1 100%', md: '0 0 200px' }}>
								<FilterInput
									aria-label="Document month"
									type="month"
									value={month}
									max={maxMonth}
									onChange={(event) => event.target.value && setMonth(event.target.value)}
								/>
							</FilterField>
						) : (
							<>
								<FilterField label="From month" flex={{ base: '1 1 100%', md: '0 0 180px' }}>
									<FilterInput
										aria-label="From month"
										type="month"
										value={fromMonth}
										max={toMonth || maxMonth}
										onChange={(event) => event.target.value && setFromMonth(event.target.value)}
									/>
								</FilterField>
								<FilterField label="To month" flex={{ base: '1 1 100%', md: '0 0 180px' }}>
									<FilterInput
										aria-label="To month"
										type="month"
										value={toMonth}
										min={fromMonth}
										max={maxMonth}
										onChange={(event) => event.target.value && setToMonth(event.target.value)}
									/>
								</FilterField>
							</>
						)}
					</FilterBar>
				)}
			>
				{selectedMonths.length === 0 ? (
					<Alert status="warning" borderRadius="md" mb={4}>
						<AlertIcon />
						Choose a valid month range (from month must be before or equal to to month).
					</Alert>
				) : null}

				{/* Cohesive full-width Document Pack workspace */}
				<Stack spacing={4}>
					{/* Summary banner matching dashboard hero style */}
					<Flex
						px={{ base: 4, md: 6 }}
						py={4}
						borderRadius="14px"
						border="1px solid"
						borderColor="brand.100"
						bg="linear-gradient(135deg, #f8faff 0%, #eef2ff 100%)"
						justify="space-between"
						align={{ base: 'flex-start', md: 'center' }}
						gap={4}
						flexWrap="wrap"
					>
						<Box>
							<HStack spacing={2} mb={0.5}>
								<Text fontSize="11px" fontWeight="700" letterSpacing="0.1em" textTransform="uppercase" color="brand.600">
									Document pack
								</Text>
								<Badge colorScheme="brand" variant="subtle" borderRadius="full" px={2} fontSize="10px">
									{selectedDocs.length} / {DOCUMENTS.length} selected
								</Badge>
							</HStack>
							<Text fontSize={{ base: 'lg', md: 'xl' }} fontWeight="800" color="slate.900" letterSpacing="-0.02em">
								{locationName || 'Location'}
							</Text>
							<Text fontSize="xs" color="slate.600" mt={0.5}>
								Toggle the documents you want to include, then download or print in one merged PDF.
							</Text>
						</Box>

						<HStack spacing={2.5} flexWrap="wrap">
							<Flex
								align="center"
								gap={2.5}
								px={3.5}
								py={2}
								bg="white"
								border="1px solid"
								borderColor="slate.200"
								borderRadius="10px"
								boxShadow="xs"
							>
								<CalendarIcon color="brand.500" boxSize={3.5} />
								<Box>
									<Text fontSize="10px" fontWeight="700" color="slate.400" textTransform="uppercase" letterSpacing="0.06em" lineHeight="1">
										Period
									</Text>
									<Text fontSize="sm" fontWeight="700" color="slate.800" mt={0.5}>
										{periodText}
									</Text>
								</Box>
							</Flex>

							<Flex
								align="center"
								gap={3}
								px={3.5}
								py={2}
								bg="white"
								border="1px solid"
								borderColor="slate.200"
								borderRadius="10px"
								boxShadow="xs"
							>
								<Box>
									<Text fontSize="10px" fontWeight="700" color="slate.400" textTransform="uppercase" letterSpacing="0.06em" lineHeight="1">
										In one PDF
									</Text>
									<Text fontSize="sm" fontWeight="800" color="brand.600" mt={0.5}>
										{selectedDocs.length * selectedMonths.length || 0} docs
									</Text>
								</Box>
								<Button
									size="xs"
									variant="ghost"
									colorScheme="brand"
									borderRadius="8px"
									onClick={() => {
										const allOn = selectedDocs.length === DOCUMENTS.length;
										const next = {} as Record<DocKey, boolean>;
										for (const d of DOCUMENTS) next[d.key] = !allOn;
										setEnabled(next);
									}}
								>
									{selectedDocs.length === DOCUMENTS.length ? 'Clear all' : 'Select all'}
								</Button>
							</Flex>
						</HStack>
					</Flex>

					{/* Modern 2-column selectable document cards */}
					<SimpleGrid columns={{ base: 1, md: 2 }} spacing={3.5}>
						{orderedDocuments.map((doc, index) => {
							const isOn = enabled[doc.key];
							const statutoryKey: StatutoryDocType | null =
								doc.key === 'bank_statement'
								|| doc.key === 'epf_ecr'
								|| doc.key === 'esic'
								|| doc.key === 'payment_confirmation_receipt'
								|| doc.key === 'pf_provisional_challan'
								|| doc.key === 'esic_transaction_details'
								|| doc.key === 'esic_transaction_details_2'
								|| doc.key === 'extra_documents'
								|| doc.key === 'e_invoice'
									? doc.key
									: null;
							const isStatutory = statutoryKey !== null;
							const ready = statutoryKey ? statutoryReady[statutoryKey] : undefined;
							return (
								<Flex
									key={doc.key}
									direction="column"
									position="relative"
									overflow="hidden"
									p={4}
									pl={5}
									borderRadius="14px"
									bg={isOn ? 'white' : 'slate.50'}
									border="1px solid"
									borderColor={isOn ? 'slate.200' : 'slate.200'}
									boxShadow={isOn ? '0 2px 10px rgba(15, 23, 42, 0.04)' : 'none'}
									opacity={isOn ? 1 : 0.68}
									transition="all 0.18s ease"
									_before={{
										content: '""',
										position: 'absolute',
										left: 0,
										top: 0,
										bottom: 0,
										w: '3.5px',
										bg: isOn ? 'brand.500' : 'slate.200',
										transition: 'background 0.18s ease',
									}}
									_hover={{
										borderColor: isOn ? 'brand.300' : 'slate.300',
										boxShadow: '0 8px 22px rgba(79, 70, 229, 0.09)',
										transform: 'translateY(-1px)',
									}}
								>
									{/* Card Header: Icon + Title + Step # + Switch */}
									<Flex align="center" justify="space-between" gap={3}>
										<HStack spacing={3} minW={0}>
											<Flex
												w="38px"
												h="38px"
												borderRadius="10px"
												align="center"
												justify="center"
												flexShrink={0}
												bg={isOn ? 'linear-gradient(135deg, #EEF2FF 0%, #E0E7FF 100%)' : 'slate.100'}
												color={isOn ? 'brand.600' : 'slate.400'}
												border="1px solid"
												borderColor={isOn ? 'brand.100' : 'slate.200'}
											>
												{doc.icon}
											</Flex>
											<Box minW={0}>
												<HStack spacing={2} align="center">
													<Text fontWeight="700" fontSize="14.5px" color="slate.900" letterSpacing="-0.01em" noOfLines={1}>
														{doc.title}
													</Text>
													<Text
														as="span"
														fontFamily="mono"
														fontSize="10px"
														fontWeight="700"
														px={1.5}
														py={0.5}
														borderRadius="md"
														bg={isOn ? 'brand.50' : 'slate.100'}
														color={isOn ? 'brand.600' : 'slate.400'}
													>
														#{String(index + 1).padStart(2, '0')}
													</Text>
												</HStack>
											</Box>
										</HStack>

										<Switch
											aria-label={`Include ${doc.title}`}
											colorScheme="brand"
											size="md"
											isChecked={isOn}
											onChange={() => toggleDoc(doc.key)}
											flexShrink={0}
										/>
									</Flex>

									{/* Description */}
									<Text fontSize="12.5px" color="slate.500" mt={2.5} mb={3.5} lineHeight="1.5" noOfLines={2}>
										{doc.description}
									</Text>

									{/* Aligned Bottom Metadata Strip */}
									<Flex
										mt="auto"
										pt={2.5}
										borderTop="1px solid"
										borderColor="slate.100"
										align="center"
										justify="space-between"
										gap={2}
										flexWrap="wrap"
									>
										<HStack spacing={1.5} flexWrap="wrap">
											<Badge
												px={2}
												py={0.5}
												borderRadius="md"
												bg="slate.100"
												color="slate.600"
												fontSize="10px"
												fontWeight="700"
												letterSpacing="0.02em"
											>
												{doc.formLabel}
											</Badge>

											{isStatutory && ready === true ? (
												<HStack
													spacing={1}
													px={2}
													py={0.5}
													borderRadius="full"
													bg="green.50"
													border="1px solid"
													borderColor="green.100"
												>
													<Box w="6px" h="6px" borderRadius="full" bg="green.500" />
													<Text fontSize="10px" fontWeight="700" color="green.700" textTransform="uppercase">
														Ready
													</Text>
												</HStack>
											) : null}

											{isStatutory && ready === false ? (
												<HStack
													spacing={1}
													px={2}
													py={0.5}
													borderRadius="full"
													bg="orange.50"
													border="1px solid"
													borderColor="orange.100"
												>
													<Box w="6px" h="6px" borderRadius="full" bg="orange.400" />
													<Text fontSize="10px" fontWeight="700" color="orange.700" textTransform="uppercase">
														Upload PDF
													</Text>
												</HStack>
											) : null}

											{doc.key === 'bank_statement' && bankCloneCount > 0 ? (
												<Badge
													colorScheme="brand"
													variant="subtle"
													borderRadius="full"
													px={2}
													py={0.5}
													fontSize="10px"
													fontWeight="700"
												>
													{bankCloneCount} DB entries
												</Badge>
											) : null}
										</HStack>

										{doc.key === 'bank_statement' ? (
											<Button
												size="xs"
												h="26px"
												px={2.5}
												colorScheme="brand"
												variant="outline"
												bg="brand.50"
												borderColor="brand.200"
												_hover={{ bg: 'brand.100', borderColor: 'brand.300' }}
												borderRadius="7px"
												fontWeight="600"
												leftIcon={<DownloadIcon />}
												isLoading={isDownloadingClone}
												loadingText="Generating…"
												isDisabled={bankCloneCount === 0}
												onClick={() => void downloadClonedBankStatement()}
											>
												Cloned PDF
											</Button>
										) : (
											<Text
												fontSize="11px"
												fontWeight="600"
												color={isOn ? 'brand.600' : 'slate.400'}
											>
												{isOn ? 'Included' : 'Skipped'}
											</Text>
										)}
									</Flex>
								</Flex>
							);
						})}
					</SimpleGrid>

					{selectedDocs.length === 0 ? (
						<Alert status="info" borderRadius="12px" fontSize="sm">
							<AlertIcon />
							Turn on at least one document to download or print.
						</Alert>
					) : null}

					{/* Clean footer action bar */}
					<Flex
						px={{ base: 4, md: 5 }}
						py={3.5}
						borderRadius="14px"
						bg="slate.50"
						border="1px solid"
						borderColor="slate.200"
						gap={3}
						align="center"
						justify="space-between"
						flexWrap="wrap"
					>
						<Text fontSize="xs" color="slate.600">
							<strong>{selectedDocs.length}</strong> of {DOCUMENTS.length} documents selected ·{' '}
							<strong>{selectedMonths.length}</strong> month{selectedMonths.length === 1 ? '' : 's'} · Empty months are skipped automatically.
						</Text>
						<HStack spacing={2}>
							<ActionButton
								tone="neutral"
								bg="white"
								color="slate.700"
								leftIcon={<PrintIcon boxSize={4} />}
								isDisabled={!canExport}
								isLoading={busyAction === 'print'}
								loadingText={progress || 'Preparing…'}
								onClick={() => void exportAll('print')}
							>
								Print selected
							</ActionButton>
							<ActionButton
								leftIcon={busyAction === 'download' ? undefined : <CheckIcon />}
								isDisabled={!canExport}
								isLoading={busyAction === 'download'}
								loadingText={progress || 'Preparing…'}
								onClick={() => void exportAll('download')}
							>
								Download selected
							</ActionButton>
						</HStack>
					</Flex>
				</Stack>
			</ContentCard>

			<DocumentPackPipelineModal
				isOpen={isDownloading}
				action={busyAction}
				items={selectedDocs.map((doc) => ({
					key: doc.key,
					title: doc.title,
					icon: doc.icon,
				}))}
				stepStatuses={stepStatuses}
				activeKey={activeStepKey}
				progressText={progress}
			/>
		</Stack>
	);
}

export default LocationGetAllDocumentsPage;
