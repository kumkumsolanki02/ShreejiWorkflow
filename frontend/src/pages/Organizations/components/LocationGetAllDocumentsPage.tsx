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
import { downloadBlob, type PdfAction } from '../../../utils/pdfOutput';
import {
	downloadLocationDocumentsPack,
	type PackDocumentKey,
	type PackStepStatus,
} from '../utils/locationDocumentsPack';
import DocumentPackPipelineModal from './DocumentPackPipelineModal';

type LocationGetAllDocumentsPageProps = {
	organizationId: string;
	locationId: string;
	locationName?: string;
	locationOpNumber?: string;
	locationAddress?: string;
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
		description: 'Cover letter and labour-payment undertaking — printed first in the PDF pack.',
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
		key: 'bank_invoice',
		title: 'Bank invoice',
		formLabel: 'NEFT letter',
		description: 'Employee bank payment letter with account details.',
		icon: <WalletIcon boxSize={5} />,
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
	return fallback;
}

function LocationGetAllDocumentsPage({
	organizationId,
	locationId,
	locationName,
	locationOpNumber,
	locationAddress,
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
		bank_invoice: true,
		wage_register: true,
		bank_statement: true,
		epf_ecr: true,
		esic: true,
	});
	const [isDownloading, setIsDownloading] = useState(false);
	const [isDownloadingClone, setIsDownloadingClone] = useState(false);
	const [busyAction, setBusyAction] = useState<'download' | 'print' | null>(null);
	const [progress, setProgress] = useState('');
	const [stepStatuses, setStepStatuses] = useState<Partial<Record<PackDocumentKey, PackStepStatus>>>({});
	const [activeStepKey, setActiveStepKey] = useState<PackDocumentKey | null>(null);
	const [statutoryReady, setStatutoryReady] = useState<Partial<Record<StatutoryDocType, boolean>>>({});
	const [bankCloneCount, setBankCloneCount] = useState(0);

	const selectedDocs = useMemo(() => DOCUMENTS.filter((doc) => enabled[doc.key]), [enabled]);
	const selectedMonths = useMemo(
		() => (rangeMode === 'single' ? (month ? [month] : []) : monthsBetween(fromMonth, toMonth)),
		[rangeMode, month, fromMonth, toMonth],
	);

	useEffect(() => {
		let cancelled = false;
		const statutoryMonth = rangeMode === 'single' ? month : fromMonth;
		if (!statutoryMonth || !organizationId || !locationId) {
			setStatutoryReady({});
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
				};
				for (const row of result.documents) {
					ready[row.docType] = true;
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
				locationAddress,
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
				subtitle="Cover letter, attendance, invoice, bank invoice, wage register, bank statement, EPF ECR and ESIC for this location"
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

				{/* PDF / form style preview sheet */}
				<Box
					mx="auto"
					maxW="720px"
					bg="white"
					border="1px solid"
					borderColor="slate.300"
					borderRadius="sm"
					boxShadow="0 12px 40px rgba(15, 23, 42, 0.08)"
					overflow="hidden"
				>
					<Box
						px={{ base: 5, md: 8 }}
						py={5}
						borderBottom="2px solid"
						borderColor="slate.800"
						bg="linear-gradient(180deg, #f8fafc 0%, #ffffff 100%)"
					>
						<Flex justify="space-between" align="flex-start" gap={4} flexWrap="wrap">
							<Box>
								<Text fontSize="11px" fontWeight="700" letterSpacing="0.14em" textTransform="uppercase" color="slate.500">
									Document pack
								</Text>
								<Text mt={1} fontSize={{ base: 'xl', md: '2xl' }} fontWeight="800" color="slate.900" letterSpacing="-0.02em">
									{locationName || 'Location'}
								</Text>
								<Text mt={1} fontSize="sm" color="slate.600">
									Select documents below, then download in one click.
								</Text>
							</Box>
							<Box
								minW="140px"
								px={3}
								py={2}
								border="1px solid"
								borderColor="slate.200"
								borderRadius="md"
								bg="white"
							>
								<HStack spacing={2} mb={1}>
									<CalendarIcon color="brand.500" boxSize={3.5} />
									<Text fontSize="10px" fontWeight="700" color="slate.500" textTransform="uppercase" letterSpacing="0.08em">
										Period
									</Text>
								</HStack>
								<Text fontSize="sm" fontWeight="700" color="slate.900">{periodText}</Text>
								<Text fontSize="xs" color="slate.500" mt={0.5}>
									{selectedMonths.length} month{selectedMonths.length === 1 ? '' : 's'} · {selectedDocs.length} doc{selectedDocs.length === 1 ? '' : 's'}
								</Text>
							</Box>
						</Flex>
					</Box>

					<Stack spacing={0} divider={<Box borderBottom="1px dashed" borderColor="slate.200" />}>
						{DOCUMENTS.map((doc, index) => {
							const isOn = enabled[doc.key];
							const isStatutory = doc.key === 'bank_statement' || doc.key === 'epf_ecr' || doc.key === 'esic';
							const ready = isStatutory ? statutoryReady[doc.key] : undefined;
							return (
								<Flex
									key={doc.key}
									px={{ base: 5, md: 8 }}
									py={4}
									gap={4}
									align="center"
									bg={isOn ? 'white' : 'slate.50'}
									opacity={isOn ? 1 : 0.72}
									transition="background 0.15s, opacity 0.15s"
								>
									<Text
										w="28px"
										flexShrink={0}
										fontFamily="mono"
										fontSize="sm"
										fontWeight="700"
										color="slate.400"
									>
										{String(index + 1).padStart(2, '0')}
									</Text>
									<Flex
										w="44px"
										h="44px"
										flexShrink={0}
										borderRadius="md"
										align="center"
										justify="center"
										bg={isOn ? 'brand.50' : 'slate.100'}
										color={isOn ? 'brand.600' : 'slate.400'}
										border="1px solid"
										borderColor={isOn ? 'brand.100' : 'slate.200'}
									>
										{doc.icon}
									</Flex>
									<Box flex="1" minW={0}>
										<HStack spacing={2} flexWrap="wrap">
											<Text fontWeight="700" color="slate.900">{doc.title}</Text>
											<Text
												as="span"
												px={2}
												py={0.5}
												borderRadius="sm"
												bg="slate.100"
												color="slate.600"
												fontSize="11px"
												fontWeight="700"
												letterSpacing="0.04em"
												textTransform="uppercase"
											>
												{doc.formLabel}
											</Text>
											{isStatutory && ready === true ? (
												<Badge colorScheme="green" variant="subtle">Ready</Badge>
											) : null}
											{isStatutory && ready === false ? (
												<Badge colorScheme="orange" variant="subtle">Upload on Statutory PDFs</Badge>
											) : null}
											{doc.key === 'bank_statement' && bankCloneCount > 0 ? (
												<Badge colorScheme="brand" variant="subtle">{bankCloneCount} DB entries</Badge>
											) : null}
										</HStack>
										<Text fontSize="sm" color="slate.500" mt={0.5} noOfLines={2}>
											{doc.description}
										</Text>
										{doc.key === 'bank_statement' ? (
											<Box mt={2}>
												<Button
													size="xs"
													colorScheme="brand"
													variant="outline"
													leftIcon={<DownloadIcon />}
													isLoading={isDownloadingClone}
													loadingText="Generating…"
													isDisabled={bankCloneCount === 0}
													onClick={() => void downloadClonedBankStatement()}
												>
													Download Cloned Statement PDF
												</Button>
											</Box>
										) : null}
									</Box>
									<Stack spacing={1} align="flex-end" flexShrink={0}>
										<Text fontSize="11px" fontWeight="600" color={isOn ? 'green.600' : 'slate.400'}>
											{isOn ? 'Included' : 'Off'}
										</Text>
										<Switch
											aria-label={`Include ${doc.title}`}
											colorScheme="brand"
											isChecked={isOn}
											onChange={() => toggleDoc(doc.key)}
										/>
									</Stack>
								</Flex>
							);
						})}
					</Stack>

					<Box px={{ base: 5, md: 8 }} py={4} bg="slate.50" borderTop="1px solid" borderColor="slate.200">
						<SimpleGrid columns={{ base: 1, sm: 3 }} spacing={3} mb={4}>
							<Box>
								<Text fontSize="10px" fontWeight="700" color="slate.500" textTransform="uppercase" letterSpacing="0.08em">Included</Text>
								<Text fontWeight="700" color="slate.900">{selectedDocs.length} / {DOCUMENTS.length}</Text>
							</Box>
							<Box>
								<Text fontSize="10px" fontWeight="700" color="slate.500" textTransform="uppercase" letterSpacing="0.08em">Months</Text>
								<Text fontWeight="700" color="slate.900">{selectedMonths.length || '—'}</Text>
							</Box>
							<Box>
								<Text fontSize="10px" fontWeight="700" color="slate.500" textTransform="uppercase" letterSpacing="0.08em">In one PDF</Text>
								<Text fontWeight="700" color="slate.900">{selectedDocs.length * selectedMonths.length || '—'}</Text>
							</Box>
						</SimpleGrid>

						{selectedDocs.length === 0 ? (
							<Alert status="info" borderRadius="md" mb={3} fontSize="sm">
								<AlertIcon />
								Turn on at least one document to download.
							</Alert>
						) : null}

						<Flex gap={3} align="center" justify="space-between" flexWrap="wrap">
							<Text fontSize="xs" color="slate.500">
								Empty months are skipped automatically.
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
					</Box>
				</Box>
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
