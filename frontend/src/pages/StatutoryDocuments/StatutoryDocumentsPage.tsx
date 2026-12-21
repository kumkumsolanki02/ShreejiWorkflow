import { CalendarIcon, DeleteIcon, DownloadIcon, ViewIcon } from '@chakra-ui/icons';
import {
	Badge,
	Box,
	Button,
	Flex,
	HStack,
	Image,
	Modal,
	ModalBody,
	ModalCloseButton,
	ModalContent,
	ModalHeader,
	ModalOverlay,
	SimpleGrid,
	Stack,
	Tab,
	TabList,
	TabPanel,
	TabPanels,
	Tabs,
	Text,
	useToast,
} from '@chakra-ui/react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
	CalendarArt,
	ConfirmDialog,
	ContentCard,
	DataTable,
	EmptyState,
	EntityCell,
	FileDropzone,
	FileIcon,
	FilterBar,
	FilterField,
	FilterInput,
	FolderIcon,
	IconAction,
	PageHeader,
	PeopleArt,
	PeopleIcon,
	ScrollableNav,
	StatStrip,
	TableFooter,
	WalletArt,
	WalletIcon,
	type DataTableColumn,
} from '../../components/ui';
import { ApiError } from '../../services/api';
import {
	deleteStatutorySource,
	distributeStatutoryDocuments,
	fetchStatutoryDocumentBlob,
	fetchStatutorySourceBlob,
	listBankStatementTransactions,
	listStatutoryDocuments,
	type BankStatementTransactionRow,
	type BankTransactionStatus,
	type StatutoryDocType,
	type StatutoryLocationResult,
	type StatutorySourceUpload,
} from '../../services/statutoryDocumentService';
import { downloadBlob } from '../../utils/pdfOutput';

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_STORAGE_KEY = 'statutory-pdfs-month';
const STATUTORY_UPLOAD_STAGES = [
	'Uploading PDF…',
	'Saving to Cloudinary…',
	'Reading pages…',
	'Matching locations…',
	'Almost done…',
] as const;
const GLOBAL_UPLOAD_STAGES = [
	'Uploading PDF…',
	'Saving to Cloudinary…',
	'Reading pages…',
	'Attaching for every location…',
	'Almost done…',
] as const;
const UPLOAD_ACCEPT = [
	'.pdf',
	'.xlsx',
	'.xls',
	'.csv',
	'.png',
	'.jpg',
	'.jpeg',
	'.webp',
	'application/pdf',
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	'application/vnd.ms-excel',
	'text/csv',
	'image/png',
	'image/jpeg',
	'image/webp',
].join(',');
const UPLOAD_FORMATS = ['PDF', 'XLSX', 'XLS', 'CSV', 'PNG', 'JPG', 'WEBP'] as const;
const UPLOAD_HINT = 'Auto-uploads on choose / drop · Cloudinary · max 25 MB';

function fileKindLabel(fileName = '', mimeType = '') {
	const name = fileName.toLowerCase();
	const mime = mimeType.toLowerCase();
	if (name.endsWith('.pdf') || mime.includes('pdf')) return 'PDF';
	if (name.endsWith('.xlsx') || mime.includes('spreadsheetml')) return 'XLSX';
	if (name.endsWith('.xls') || mime.includes('ms-excel')) return 'XLS';
	if (name.endsWith('.csv') || mime.includes('csv')) return 'CSV';
	if (name.endsWith('.png') || mime.includes('png')) return 'PNG';
	if (name.endsWith('.webp') || mime.includes('webp')) return 'WEBP';
	if (name.endsWith('.jpg') || name.endsWith('.jpeg') || mime.includes('jpeg')) return 'JPG';
	return 'FILE';
}

function canPreviewInBrowser(fileName = '', mimeType = '') {
	const kind = fileKindLabel(fileName, mimeType);
	return kind === 'PDF' || kind === 'PNG' || kind === 'JPG' || kind === 'WEBP';
}

type PreviewState = {
	title: string;
	url: string;
	kind: string;
};

type DocConfig = {
	key: StatutoryDocType;
	title: string;
	shortTitle: string;
	description: string;
	matchHint: string;
	icon: ReactNode;
	needsPassword?: boolean;
	/** Same file for every location — no employee page split. */
	isGlobal?: boolean;
};

const DOC_CONFIGS: DocConfig[] = [
	{
		key: 'bank_statement',
		title: 'Bank statement',
		shortTitle: 'Bank',
		description: 'NEFT bank statements for the selected payroll month.',
		matchHint: 'PDF pages match NEFT accounts',
		icon: <WalletIcon boxSize={4} />,
		needsPassword: true,
	},
	{
		key: 'epf_ecr',
		title: 'EPF ECR',
		shortTitle: 'ECR',
		description: 'EPFO ECR files — PDF pages split by UAN.',
		matchHint: 'PDF pages match employee UAN',
		icon: <FolderIcon boxSize={4} />,
	},
	{
		key: 'esic',
		title: 'ESIC contribution',
		shortTitle: 'ESIC',
		description: 'ESIC contribution files for the selected month.',
		matchHint: 'PDF pages match ESIC IP numbers',
		icon: <FileIcon boxSize={4} />,
	},
	{
		key: 'payment_confirmation_receipt',
		title: 'Payment confirmation receipt',
		shortTitle: 'Receipt',
		description: 'Monthly payment confirmation receipt — same PDF for every location.',
		matchHint: 'Global · included in all location Get all documents',
		icon: <WalletIcon boxSize={4} />,
		isGlobal: true,
	},
	{
		key: 'pf_provisional_challan',
		title: 'PF Provisional Challan',
		shortTitle: 'PF Challan',
		description: 'Monthly PF provisional challan — same PDF for every location.',
		matchHint: 'Global · included in all location Get all documents',
		icon: <FolderIcon boxSize={4} />,
		isGlobal: true,
	},
	{
		key: 'esic_transaction_details',
		title: 'ESIC Transaction Details',
		shortTitle: 'ESIC Txn',
		description: 'Monthly ESIC transaction details. Get all documents attaches the file whose employer code matches the location ESIC.',
		matchHint: 'Either slot · matched by ESIC employer code',
		icon: <FileIcon boxSize={4} />,
		isGlobal: true,
	},
	{
		key: 'esic_transaction_details_2',
		title: 'ESIC Transaction Details 2',
		shortTitle: 'ESIC Txn 2',
		description: 'Second monthly ESIC transaction upload. Slot order does not matter — the employer code is matched.',
		matchHint: 'Either slot · matched by ESIC employer code',
		icon: <FileIcon boxSize={4} />,
		isGlobal: true,
	},
	{
		key: 'extra_documents',
		title: 'Extra documents',
		shortTitle: 'Extras',
		description: 'Optional client extras for the month — included in every location Get all documents when uploaded.',
		matchHint: 'Global · optional · included when uploaded',
		icon: <FileIcon boxSize={4} />,
		isGlobal: true,
	},
];

const pillTab = {
	h: '40px',
	px: 4,
	gap: 2,
	flexShrink: 0,
	borderRadius: '10px',
	fontSize: 'sm',
	fontWeight: '600',
	color: 'slate.600',
	whiteSpace: 'nowrap' as const,
	transition: 'all 0.15s ease',
	_hover: { bg: 'white', color: 'slate.900' },
	_selected: { bg: 'white', color: 'brand.600', boxShadow: 'sm', border: '1px solid', borderColor: 'slate.200' },
};

function monthValue(date: Date) {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

const MONTH_PRESETS = [
	{ label: 'This month', value: () => monthValue(new Date()) },
	{
		label: 'Last month',
		value: () => {
			const today = new Date();
			return monthValue(new Date(today.getFullYear(), today.getMonth() - 1, 1));
		},
	},
];

function previousMonth() {
	const today = new Date();
	return monthValue(new Date(today.getFullYear(), today.getMonth() - 1, 1));
}

function readStoredMonth() {
	try {
		const value = window.localStorage.getItem(MONTH_STORAGE_KEY) || '';
		if (/^\d{4}-\d{2}$/.test(value)) return value;
	} catch {
		/* ignore */
	}
	return previousMonth();
}

function monthLabel(month: string) {
	const [year, number] = month.split('-').map(Number);
	if (!year || !number) return month;
	return `${MONTH_NAMES[number - 1] ?? ''} ${year}`;
}

function errorMessage(error: unknown, fallback: string) {
	return error instanceof ApiError ? error.message : fallback;
}

function formatSize(bytes: number) {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatUpdatedAt(value?: string) {
	if (!value) return '';
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return '';
	return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function SectionTab({ icon, children, badge }: { icon: ReactNode; children: ReactNode; badge?: ReactNode }) {
	return (
		<Tab {...pillTab}>
			<Box as="span" display="grid" placeItems="center" w="22px" h="22px" borderRadius="7px" bg="brand.50" color="brand.600">
				{icon}
			</Box>
			{children}
			{badge}
		</Tab>
	);
}

function MonthPresetBar({ month, onChange }: { month: string; onChange: (value: string) => void }) {
	return (
		<HStack spacing={1} p={1} h="40px" bg="white" border="1px solid" borderColor="slate.200" borderRadius="10px">
			{MONTH_PRESETS.map((preset) => {
				const value = preset.value();
				const isActive = value === month;
				return (
					<Button
						key={preset.label}
						size="xs"
						h="30px"
						px={3}
						borderRadius="8px"
						fontWeight="600"
						variant="ghost"
						bg={isActive ? 'brand.500' : 'transparent'}
						color={isActive ? 'white' : 'slate.600'}
						_hover={{ bg: isActive ? 'brand.600' : 'slate.100' }}
						onClick={() => onChange(value)}
					>
						{preset.label}
					</Button>
				);
			})}
		</HStack>
	);
}

function SectionLabel({ children }: { children: ReactNode }) {
	return (
		<Text fontSize="11px" fontWeight="700" color="slate.500" letterSpacing="0.08em" textTransform="uppercase">
			{children}
		</Text>
	);
}

/** One card workspace: upload | files | location splits — mirrors Payroll / Bank invoice cards. */
function DocTypeSection({
	config,
	month,
	sources,
	attachedRows,
	isLoading,
	onChanged,
}: {
	config: DocConfig;
	month: string;
	sources: StatutorySourceUpload[];
	attachedRows: StatutoryLocationResult[];
	isLoading: boolean;
	onChanged: () => void;
}) {
	const toast = useToast();
	const [password, setPassword] = useState('');
	const [isUploading, setIsUploading] = useState(false);
	const [uploadingFiles, setUploadingFiles] = useState<File[]>([]);
	const [busyId, setBusyId] = useState('');
	const [pendingDelete, setPendingDelete] = useState<StatutorySourceUpload | null>(null);
	const [isDeleting, setIsDeleting] = useState(false);
	const [preview, setPreview] = useState<PreviewState | null>(null);
	const passwordRef = useRef(password);
	passwordRef.current = password;

	useEffect(() => () => {
		if (preview?.url) URL.revokeObjectURL(preview.url);
	}, [preview]);

	function closePreview() {
		setPreview((current) => {
			if (current?.url) URL.revokeObjectURL(current.url);
			return null;
		});
	}

	async function uploadFiles(nextFiles: File[]) {
		if (!nextFiles.length || isUploading) return;
		if (!month) {
			toast({ title: 'Choose a payroll month first.', status: 'warning', position: 'top' });
			return;
		}
		setUploadingFiles(nextFiles);
		setIsUploading(true);
		try {
			const result = await distributeStatutoryDocuments({
				docType: config.key,
				month,
				files: nextFiles,
				password: passwordRef.current || undefined,
			});
			onChanged();
			toast({
				title: `${nextFiles.length} file${nextFiles.length === 1 ? '' : 's'} uploaded`,
				description: result.warning
					|| (config.isGlobal
						? `${result.sources.length} saved · same PDF for every location`
						: `${result.sources.length} saved · ${result.locationCount} location${result.locationCount === 1 ? '' : 's'} updated`),
				status: result.warning ? 'warning' : 'success',
				position: 'top',
				duration: result.warning ? 7000 : 4000,
			});
		} catch (error) {
			toast({ title: errorMessage(error, 'Unable to upload to Cloudinary.'), status: 'error', position: 'top' });
		} finally {
			setIsUploading(false);
			setUploadingFiles([]);
		}
	}

	async function downloadSource(row: StatutorySourceUpload) {
		setBusyId(`open-${row.id}`);
		try {
			const blob = await fetchStatutorySourceBlob(row.id, row.fileName, row.mimeType);
			downloadBlob(blob, row.fileName || `${row.docType}-${row.month}`);
		} catch (error) {
			toast({ title: errorMessage(error, 'Unable to open this file.'), status: 'error', position: 'top' });
		} finally {
			setBusyId('');
		}
	}

	async function previewSource(row: StatutorySourceUpload) {
		const kind = fileKindLabel(row.fileName, row.mimeType);
		if (!canPreviewInBrowser(row.fileName, row.mimeType)) {
			toast({
				title: 'Preview not available',
				description: `${kind} files can be downloaded instead.`,
				status: 'info',
				position: 'top',
			});
			return;
		}
		setBusyId(`preview-${row.id}`);
		try {
			const blob = await fetchStatutorySourceBlob(row.id, row.fileName, row.mimeType);
			const url = URL.createObjectURL(blob);
			setPreview((current) => {
				if (current?.url) URL.revokeObjectURL(current.url);
				return { title: row.fileName || 'Preview', url, kind };
			});
		} catch (error) {
			toast({ title: errorMessage(error, 'Unable to preview this file.'), status: 'error', position: 'top' });
		} finally {
			setBusyId('');
		}
	}

	async function confirmDelete() {
		if (!pendingDelete) return;
		setIsDeleting(true);
		try {
			await deleteStatutorySource(pendingDelete.id);
			onChanged();
			toast({
				title: 'File deleted',
				description: `${pendingDelete.fileName || 'Upload'} removed from Cloudinary and database.`,
				status: 'success',
				position: 'top',
			});
			setPendingDelete(null);
		} catch (error) {
			toast({ title: errorMessage(error, 'Unable to delete this file.'), status: 'error', position: 'top' });
		} finally {
			setIsDeleting(false);
		}
	}

	async function previewLocation(row: StatutoryLocationResult) {
		setBusyId(`loc-preview-${row.id}`);
		try {
			const blob = await fetchStatutoryDocumentBlob({
				organizationId: row.organizationId,
				locationId: row.locationId,
				month: row.month,
				docType: row.docType,
				fileName: row.fileName || `${row.docType}-${row.month}.pdf`,
			});
			const url = URL.createObjectURL(blob);
			setPreview((current) => {
				if (current?.url) URL.revokeObjectURL(current.url);
				return {
					title: row.fileName || row.locationName || 'Location PDF',
					url,
					kind: 'PDF',
				};
			});
		} catch (error) {
			toast({ title: errorMessage(error, 'Unable to preview this PDF.'), status: 'error', position: 'top' });
		} finally {
			setBusyId('');
		}
	}

	async function downloadLocation(row: StatutoryLocationResult) {
		setBusyId(`loc-${row.id}`);
		try {
			const blob = await fetchStatutoryDocumentBlob({
				organizationId: row.organizationId,
				locationId: row.locationId,
				month: row.month,
				docType: row.docType,
				fileName: row.fileName || `${row.docType}-${row.month}.pdf`,
			});
			downloadBlob(blob, row.fileName || `${row.docType}-${row.month}.pdf`);
		} catch (error) {
			toast({ title: errorMessage(error, 'Unable to open this file.'), status: 'error', position: 'top' });
		} finally {
			setBusyId('');
		}
	}

	const locationColumns: DataTableColumn<StatutoryLocationResult>[] = [
		{
			key: 'location',
			header: 'Location',
			render: (row) => (
				<EntityCell
					name={row.locationName}
					subtitle={row.locationOpNumber || undefined}
					minW="180px"
				/>
			),
		},
		{
			key: 'pages',
			header: 'Pages',
			render: (row) => <Text fontWeight="700" color="slate.800">{row.pageCount}</Text>,
		},
		{
			key: 'employees',
			header: 'Employees',
			render: (row) => <Text fontWeight="800" color="slate.900">{row.matchedEmployeeCount}</Text>,
		},
		{
			key: 'actions',
			header: '',
			align: 'right',
			render: (row) => (
				<HStack spacing={1} justify="flex-end">
					<IconAction
						label="Preview PDF"
						icon={<ViewIcon />}
						tone="primary"
						isLoading={busyId === `loc-preview-${row.id}`}
						isDisabled={Boolean(busyId) && busyId !== `loc-preview-${row.id}`}
						onClick={() => void previewLocation(row)}
					/>
					<IconAction
						label={`Download ${row.locationName}`}
						icon={<DownloadIcon />}
						isLoading={busyId === `loc-${row.id}`}
						isDisabled={Boolean(busyId) && busyId !== `loc-${row.id}`}
						onClick={() => void downloadLocation(row)}
					/>
				</HStack>
			),
		},
	];

	const attachedPages = attachedRows.reduce((sum, row) => sum + row.pageCount, 0);

	return (
		<>
			<ContentCard
				noPadding
				icon={config.icon}
				title={config.title}
				subtitle={config.description}
				actions={(
					<HStack spacing={2}>
						{isUploading ? (
							<Badge colorScheme="brand" borderRadius="full" px={2.5} py={1}>Uploading…</Badge>
						) : null}
						<Badge colorScheme="gray" borderRadius="full" px={2.5} py={1}>{monthLabel(month)}</Badge>
					</HStack>
				)}
				toolbar={(
					<FilterBar variant="inset">
						<FilterField label="Match rule" flex={{ base: '1 1 100%', md: '1 1 240px' }}>
							<Flex h="40px" align="center" px={3} bg="white" border="1px solid" borderColor="slate.200" borderRadius="10px">
								<Text fontSize="sm" color="slate.700" noOfLines={1}>{config.matchHint}</Text>
							</Flex>
						</FilterField>
						<FilterField label="Formats" flex={{ base: '1 1 100%', md: '0 0 auto' }}>
							<HStack spacing={1} h="40px" flexWrap="wrap">
								{UPLOAD_FORMATS.map((format) => (
									<Badge
										key={format}
										variant="outline"
										borderColor="slate.200"
										color="slate.600"
										bg="white"
										borderRadius="md"
										px={2}
										py={1}
										fontSize="10px"
									>
										{format}
									</Badge>
								))}
							</HStack>
						</FilterField>
						{config.needsPassword ? (
							<FilterField label="PDF password" flex={{ base: '1 1 100%', md: '0 0 200px' }}>
								<FilterInput
									type="password"
									value={password}
									placeholder="Optional"
									onChange={(event) => setPassword(event.target.value)}
									isDisabled={isUploading}
								/>
							</FilterField>
						) : null}
					</FilterBar>
				)}
			>
				<Flex
					px={{ base: 4, md: 5 }}
					py={3}
					gap={{ base: 3, md: 6 }}
					flexWrap="wrap"
					borderBottom="1px solid"
					borderColor="slate.100"
					fontSize="sm"
					bg="white"
				>
					<Box minW="120px">
						<SectionLabel>Period</SectionLabel>
						<Text mt={0.5} fontWeight="700" color="slate.900">{monthLabel(month)}</Text>
					</Box>
					<Box minW="100px">
						<SectionLabel>Files</SectionLabel>
						<Text mt={0.5} fontWeight="700" color="slate.900">{isLoading ? '…' : sources.length}</Text>
					</Box>
					<Box minW="100px">
						<SectionLabel>{config.isGlobal ? 'Coverage' : 'Locations'}</SectionLabel>
						<Text mt={0.5} fontWeight="700" color="slate.900">
							{config.isGlobal ? 'All locations' : attachedRows.length}
						</Text>
					</Box>
					<Box minW="100px">
						<SectionLabel>Pages</SectionLabel>
						<Text mt={0.5} fontWeight="700" color="slate.900">
							{config.isGlobal
								? sources.reduce((sum, row) => sum + (row.pageCount || 0), 0)
								: attachedPages}
						</Text>
					</Box>
					<Box minW="160px" flex="1">
						<SectionLabel>Retention</SectionLabel>
						<Text mt={0.5} color="slate.600">Auto-delete after 5 months</Text>
					</Box>
				</Flex>

				<SimpleGrid columns={{ base: 1, lg: 2 }} spacing={0} borderBottom="1px solid" borderColor="slate.100">
					<Box
						p={{ base: 4, md: 5 }}
						borderRight={{ base: 'none', lg: '1px solid' }}
						borderBottom={{ base: '1px solid', lg: 'none' }}
						borderColor="slate.100"
					>
						<SectionLabel>Upload</SectionLabel>
						<Text mt={1} mb={3} fontSize="sm" color="slate.500">
							{isUploading
								? 'Please wait — files are uploading and being processed.'
								: 'Drop or choose files — upload starts automatically.'}
						</Text>
						<FileDropzone
							multiple
							accept={UPLOAD_ACCEPT}
							files={isUploading ? uploadingFiles : []}
							onFilesChange={(next) => { void uploadFiles(next); }}
							isUploading={isUploading}
							uploadingTitle={`Uploading ${config.title}`}
							uploadingStages={config.isGlobal ? GLOBAL_UPLOAD_STAGES : STATUTORY_UPLOAD_STAGES}
							label={`Upload ${config.title}`}
							hint={UPLOAD_HINT}
						/>
					</Box>

					<Box minH={{ lg: '280px' }} display="flex" flexDirection="column">
						<Flex
							px={{ base: 4, md: 5 }}
							py={3}
							align="center"
							justify="space-between"
							gap={2}
							borderBottom="1px solid"
							borderColor="slate.100"
							bg="slate.50"
						>
							<Box>
								<SectionLabel>This month</SectionLabel>
								<Text mt={0.5} fontSize="sm" fontWeight="700" color="slate.900">
									{config.shortTitle} files
								</Text>
							</Box>
							<Badge colorScheme={sources.length ? 'green' : 'gray'} borderRadius="full" px={2.5} py={1}>
								{isLoading ? 'Loading…' : `${sources.length} file${sources.length === 1 ? '' : 's'}`}
							</Badge>
						</Flex>

						<Box flex="1">
							{sources.length ? (
								<Stack spacing={0}>
									{sources.map((row, index) => {
										const previewable = canPreviewInBrowser(row.fileName, row.mimeType);
										return (
											<Flex
												key={row.id}
												px={{ base: 4, md: 5 }}
												py={3.5}
												gap={3}
												align="center"
												borderTop={index === 0 ? 'none' : '1px dashed'}
												borderColor="slate.200"
												bg="white"
												_hover={{ bg: 'slate.50' }}
												transition="background 0.15s"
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
													w="40px"
													h="40px"
													flexShrink={0}
													borderRadius="md"
													align="center"
													justify="center"
													bg="brand.50"
													color="brand.600"
													border="1px solid"
													borderColor="brand.100"
												>
													<FileIcon boxSize={4} />
												</Flex>
												<Box flex="1" minW={0}>
													<HStack spacing={2} flexWrap="wrap">
														<Text fontWeight="700" color="slate.900" noOfLines={1} title={row.fileName}>
															{row.fileName}
														</Text>
														<Badge variant="subtle" colorScheme="gray" borderRadius="sm" fontSize="10px">
															{fileKindLabel(row.fileName, row.mimeType)}
														</Badge>
													</HStack>
													<Text fontSize="xs" color="slate.500" mt={0.5} noOfLines={1}>
														{formatSize(row.size)}
														{row.pageCount ? ` · ${row.pageCount} page${row.pageCount === 1 ? '' : 's'}` : ''}
														{row.updatedAt ? ` · ${formatUpdatedAt(row.updatedAt)}` : ''}
													</Text>
												</Box>
												<HStack spacing={1} flexShrink={0}>
													{previewable ? (
														<IconAction
															label="Preview"
															icon={<ViewIcon />}
															tone="primary"
															isLoading={busyId === `preview-${row.id}`}
															isDisabled={Boolean(busyId) && busyId !== `preview-${row.id}`}
															onClick={() => void previewSource(row)}
														/>
													) : null}
													<IconAction
														label="Download"
														icon={<DownloadIcon />}
														isLoading={busyId === `open-${row.id}`}
														isDisabled={Boolean(busyId) && busyId !== `open-${row.id}`}
														onClick={() => void downloadSource(row)}
													/>
													<IconAction
														label="Delete"
														icon={<DeleteIcon />}
														tone="danger"
														isDisabled={Boolean(busyId) || isDeleting}
														onClick={() => setPendingDelete(row)}
													/>
												</HStack>
											</Flex>
										);
									})}
								</Stack>
							) : (
								<EmptyState
									py={10}
									icon={<FileIcon boxSize={5} />}
									title="No files for this month"
									description="Upload on the left — files stay listed here after refresh."
								/>
							)}
						</Box>
					</Box>
				</SimpleGrid>

				{config.isGlobal ? (
					<Box px={{ base: 4, md: 5 }} py={4} borderTop="1px solid" borderColor="slate.100" bg="slate.50">
						<Text fontSize="sm" fontWeight="700" color="slate.900">
							{config.key === 'esic_transaction_details' || config.key === 'esic_transaction_details_2'
								? 'Matched by ESIC employer code'
								: 'Global for every location'}
						</Text>
						<Text mt={1} fontSize="sm" color="slate.600">
							{config.key === 'esic_transaction_details' || config.key === 'esic_transaction_details_2'
								? 'Upload either transaction receipt in either slot. Get all documents checks both slots and attaches only the file whose employer code matches that location ESIC.'
								: 'This receipt is not split by employees. When any location downloads or prints Get all documents, the same monthly PDF is included in the pack.'}
						</Text>
					</Box>
				) : config.key !== 'bank_statement' && config.key !== 'epf_ecr' && config.key !== 'esic' ? (
					<Box>
						<Flex
							px={{ base: 4, md: 5 }}
							py={3}
							align="center"
							justify="space-between"
							gap={2}
							bg="slate.50"
							borderBottom="1px solid"
							borderColor="slate.100"
						>
							<HStack spacing={3}>
								<Flex
									w="36px"
									h="36px"
									borderRadius="md"
									bg="white"
									border="1px solid"
									borderColor="slate.200"
									color="brand.600"
									align="center"
									justify="center"
								>
									<FolderIcon boxSize={4} />
								</Flex>
								<Box>
									<Text fontSize="sm" fontWeight="700" color="slate.900">Location splits</Text>
									<Text fontSize="xs" color="slate.500">Matched pages for Get all documents</Text>
								</Box>
							</HStack>
							<Badge colorScheme={attachedRows.length ? 'blue' : 'gray'} borderRadius="full" px={2.5} py={1}>
								{`${attachedRows.length} location${attachedRows.length === 1 ? '' : 's'}`}
							</Badge>
						</Flex>

						{attachedRows.length ? (
							<>
								<DataTable
									columns={locationColumns}
									rows={attachedRows}
									rowKey={(row) => row.id || `${row.locationId}-${row.docType}`}
								/>
								<Text px={{ base: 4, md: 5 }} py={3} fontSize="sm" color="slate.600" borderTop="1px solid" borderColor="slate.100">
									{attachedPages} page{attachedPages === 1 ? '' : 's'} attached across {attachedRows.length} location{attachedRows.length === 1 ? '' : 's'}
								</Text>
							</>
						) : (
							<EmptyState
								py={8}
								icon={<FolderIcon boxSize={5} />}
								title="No location pages yet"
								description={sources.length
									? 'Files are saved. Pages appear when employee UAN / ESIC / account numbers match.'
									: 'Upload a matching PDF to create location splits.'}
							/>
						)}
					</Box>
				) : null}
			</ContentCard>

			<ConfirmDialog
				isOpen={Boolean(pendingDelete)}
				title="Delete this upload?"
				description={(
					<>
						<Text as="span" fontWeight="700" color="slate.800">{pendingDelete?.fileName || 'This file'}</Text>
						{' '}will be removed from Cloudinary and the database. This cannot be undone.
					</>
				)}
				confirmLabel="Delete file"
				tone="danger"
				isLoading={isDeleting}
				onClose={() => { if (!isDeleting) setPendingDelete(null); }}
				onConfirm={() => { void confirmDelete(); }}
			/>

			<Modal isOpen={Boolean(preview)} onClose={closePreview} size="6xl" isCentered>
				<ModalOverlay bg="blackAlpha.600" backdropFilter="blur(3px)" />
				<ModalContent borderRadius="lg" overflow="hidden" maxH="90vh">
					<ModalHeader pr={12} fontSize="md" noOfLines={1}>{preview?.title || 'Preview'}</ModalHeader>
					<ModalCloseButton />
					<ModalBody pb={5} pt={0}>
						{preview?.kind === 'PDF' ? (
							<Box
								w="100%"
								h={{ base: '70vh', md: '75vh' }}
								border="1px solid"
								borderColor="slate.200"
								borderRadius="md"
								bg="white"
								overflow="hidden"
							>
								<object
									data={preview.url}
									type="application/pdf"
									aria-label={preview.title}
									style={{ width: '100%', height: '100%', border: 0, display: 'block' }}
								>
									<iframe
										title={preview.title}
										src={preview.url}
										style={{ width: '100%', height: '100%', border: 0 }}
									/>
								</object>
							</Box>
						) : preview ? (
							<Flex
								align="center"
								justify="center"
								minH={{ base: '50vh', md: '60vh' }}
								border="1px solid"
								borderColor="slate.200"
								borderRadius="md"
								bg="slate.50"
								p={4}
							>
								<Image src={preview.url} alt={preview.title} maxH={{ base: '48vh', md: '58vh' }} maxW="100%" objectFit="contain" />
							</Flex>
						) : null}
					</ModalBody>
				</ModalContent>
			</Modal>
		</>
	);
}

function statusBadgeProps(status: BankTransactionStatus): { label: string; colorScheme: string } {
	if (status === 'EXACT_MATCH') return { label: 'Exact Match', colorScheme: 'green' };
	if (status === 'REVIEW_REQUIRED') return { label: 'Review Required', colorScheme: 'orange' };
	if (status === 'NON_EMPLOYEE_TRANSACTION') return { label: 'Non-Employee', colorScheme: 'gray' };
	return { label: 'Unmatched', colorScheme: 'red' };
}

function formatInrAmount(amount: number) {
	if (!amount) return '—';
	return `₹${amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const BANK_TX_PAGE_SIZE = 10;

function BankTransactionsSection({
	month,
	reloadKey,
	onCountChange,
}: {
	month: string;
	reloadKey: number;
	onCountChange?: (count: number) => void;
}) {
	const toast = useToast();
	const [rows, setRows] = useState<BankStatementTransactionRow[]>([]);
	const [summary, setSummary] = useState({
		total: 0,
		exactMatch: 0,
		reviewRequired: 0,
		unmatched: 0,
		nonEmployee: 0,
		totalAmount: 0,
	});
	const [pagination, setPagination] = useState({ page: 1, limit: BANK_TX_PAGE_SIZE, total: 0, totalPages: 1 });
	const [page, setPage] = useState(1);
	const [statusFilter, setStatusFilter] = useState<'ALL' | BankTransactionStatus>('ALL');
	const [search, setSearch] = useState('');
	const [debouncedSearch, setDebouncedSearch] = useState('');
	const [isLoading, setIsLoading] = useState(false);

	useEffect(() => {
		const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 300);
		return () => window.clearTimeout(timer);
	}, [search]);

	useEffect(() => {
		setPage(1);
	}, [month, statusFilter, debouncedSearch, reloadKey]);

	useEffect(() => {
		let alive = true;
		async function load() {
			setIsLoading(true);
			try {
				const res = await listBankStatementTransactions({
					month,
					status: statusFilter === 'ALL' ? undefined : statusFilter,
					search: debouncedSearch || undefined,
					page,
					limit: BANK_TX_PAGE_SIZE,
				});
				if (!alive) return;
				setRows(res.transactions);
				setSummary(res.summary);
				setPagination(res.pagination);
				if (res.pagination.page !== page) setPage(res.pagination.page);
				onCountChange?.(res.summary.total);
			} catch (error) {
				if (!alive) return;
				setRows([]);
				setPagination({ page: 1, limit: BANK_TX_PAGE_SIZE, total: 0, totalPages: 1 });
				toast({ title: errorMessage(error, 'Unable to load extracted bank statement data.'), status: 'error', position: 'top' });
			} finally {
				if (alive) setIsLoading(false);
			}
		}
		void load();
		return () => { alive = false; };
	}, [month, reloadKey, page, statusFilter, debouncedSearch, toast, onCountChange]);

	const columns: DataTableColumn<BankStatementTransactionRow>[] = [
		{
			key: 'date',
			header: 'Date',
			render: (row) => (
				<Box>
					<Text fontSize="sm" fontWeight="600" color="slate.800">{row.transactionDate || '—'}</Text>
					<Text fontSize="xs" color="slate.500">P.{row.pageNumber}</Text>
				</Box>
			),
		},
		{
			key: 'employee',
			header: 'Employee / Beneficiary',
			render: (row) => (
				<EntityCell
					name={row.matchedEmployeeName || row.beneficiaryName || '—'}
					subtitle={row.matchedEmployeeName && row.beneficiaryName && row.matchedEmployeeName.toLowerCase() !== row.beneficiaryName.toLowerCase()
						? `PDF: ${row.beneficiaryName}`
						: (row.sourceFileName || undefined)}
					minW="170px"
				/>
			),
		},
		{
			key: 'account',
			header: 'Account / IFSC',
			render: (row) => (
				<Box fontFamily="mono" fontSize="xs">
					<Text fontWeight="600" color="slate.800">
						{row.accountNumber || (row.maskedAccountLast4 ? `XXXX${row.maskedAccountLast4}` : '—')}
					</Text>
					{row.ifsc ? <Text color="slate.500">{row.ifsc}</Text> : null}
				</Box>
			),
		},
		{
			key: 'location',
			header: 'Location',
			render: (row) => (
				<Text fontSize="sm" color={row.locationName ? 'slate.800' : 'slate.400'} fontWeight={row.locationName ? '600' : '400'}>
					{row.locationName || '—'}
				</Text>
			),
		},
		{
			key: 'amount',
			header: 'Amount',
			align: 'right',
			render: (row) => (
				<Text fontSize="sm" fontWeight="700" color="slate.900">{formatInrAmount(row.amount)}</Text>
			),
		},
		{
			key: 'status',
			header: 'Status',
			render: (row) => {
				const badge = statusBadgeProps(row.status);
				return (
					<Badge colorScheme={badge.colorScheme} borderRadius="full" px={2.5} py={0.5} fontSize="11px">
						{badge.label}
					</Badge>
				);
			},
		},
		{
			key: 'particulars',
			header: 'Particulars',
			render: (row) => (
				<Text fontSize="xs" color="slate.600" maxW="280px" noOfLines={2} title={row.particulars}>
					{row.particulars || '—'}
				</Text>
			),
		},
	];

	const filterOptions: { key: 'ALL' | BankTransactionStatus; label: string; count: number }[] = [
		{ key: 'ALL', label: 'All', count: summary.total },
		{ key: 'EXACT_MATCH', label: 'Exact Match', count: summary.exactMatch },
		{ key: 'REVIEW_REQUIRED', label: 'Review Required', count: summary.reviewRequired },
		{ key: 'UNMATCHED', label: 'Unmatched', count: summary.unmatched },
		{ key: 'NON_EMPLOYEE_TRANSACTION', label: 'Non-Employee', count: summary.nonEmployee },
	];

	return (
		<ContentCard
			noPadding
			icon={<WalletIcon boxSize={4} />}
			title="Extracted Bank Statement Data"
			subtitle="Transaction rows from bank statement PDFs. Auto-deleted with the PDF after 5 months (Cloudinary + database)."
			actions={(
				<HStack spacing={2}>
					<Badge colorScheme="orange" borderRadius="full" px={2.5} py={1}>
						Auto-delete · 5 months
					</Badge>
					<Badge colorScheme="green" borderRadius="full" px={2.5} py={1}>
						Confirmed: {summary.exactMatch}
					</Badge>
					<Badge colorScheme="gray" borderRadius="full" px={2.5} py={1}>
						{monthLabel(month)}
					</Badge>
				</HStack>
			)}
			toolbar={(
				<FilterBar variant="inset">
					<FilterField label="Filter by status" flex={{ base: '1 1 100%', md: '1 1 auto' }}>
						<HStack spacing={1} flexWrap="wrap">
							{filterOptions.map((opt) => {
								const active = statusFilter === opt.key;
								return (
									<Button
										key={opt.key}
										size="xs"
										h="32px"
										px={3}
										borderRadius="8px"
										variant="ghost"
										bg={active ? 'brand.500' : 'white'}
										color={active ? 'white' : 'slate.700'}
										border="1px solid"
										borderColor={active ? 'brand.500' : 'slate.200'}
										_hover={{ bg: active ? 'brand.600' : 'slate.100' }}
										onClick={() => setStatusFilter(opt.key)}
									>
										{opt.label} ({opt.count})
									</Button>
								);
							})}
						</HStack>
					</FilterField>
					<FilterField label="Search" flex={{ base: '1 1 100%', md: '0 0 240px' }}>
						<FilterInput
							placeholder="Name, account, IFSC, location…"
							value={search}
							onChange={(e) => setSearch(e.target.value)}
						/>
					</FilterField>
				</FilterBar>
			)}
		>
			<DataTable
				columns={columns}
				rows={rows}
				rowKey={(row) => row.id}
				isLoading={isLoading}
				emptyTitle="No bank statement entries yet"
				emptyDescription="Upload a bank statement PDF in the Bank tab to extract and save transactions here."
				footer={pagination.total > BANK_TX_PAGE_SIZE ? (
					<TableFooter
						page={pagination.page}
						pageSize={BANK_TX_PAGE_SIZE}
						total={pagination.total}
						totalPages={pagination.totalPages}
						noun="transactions"
						isDisabled={isLoading}
						onPageChange={setPage}
					/>
				) : undefined}
			/>
		</ContentCard>
	);
}

function StatutoryDocumentsPage() {
	const toast = useToast();
	const [month, setMonth] = useState(readStoredMonth);
	const [tabIndex, setTabIndex] = useState(0);
	const [documents, setDocuments] = useState<StatutoryLocationResult[]>([]);
	const [sources, setSources] = useState<StatutorySourceUpload[]>([]);
	const [bankTxCount, setBankTxCount] = useState(0);
	const [isLoading, setIsLoading] = useState(false);
	const [reloadKey, setReloadKey] = useState(0);

	const activeDocType = DOC_CONFIGS[tabIndex]?.key || 'bank_statement';
	const activeConfig = DOC_CONFIGS[tabIndex] || DOC_CONFIGS[0];

	useEffect(() => {
		try {
			window.localStorage.setItem(MONTH_STORAGE_KEY, month);
		} catch {
			/* ignore */
		}
	}, [month]);

	useEffect(() => {
		let alive = true;
		async function load() {
			setIsLoading(true);
			try {
				const result = await listStatutoryDocuments({ month });
				if (!alive) return;
				setDocuments(result.documents);
				setSources(result.sources);
			} catch (error) {
				if (!alive) return;
				setDocuments([]);
				setSources([]);
				toast({ title: errorMessage(error, 'Unable to load saved PDFs.'), status: 'error', position: 'top' });
			} finally {
				if (alive) setIsLoading(false);
			}
		}
		void load();
		return () => { alive = false; };
	}, [month, reloadKey, toast]);

	const docsByType = useMemo(() => {
		const map = new Map<StatutoryDocType, StatutoryLocationResult[]>();
		for (const config of DOC_CONFIGS) map.set(config.key, []);
		for (const row of documents) {
			if (!map.has(row.docType)) map.set(row.docType, []);
			map.get(row.docType)?.push(row);
		}
		return map;
	}, [documents]);

	const sourcesByType = useMemo(() => {
		const map = new Map<StatutoryDocType, StatutorySourceUpload[]>();
		for (const config of DOC_CONFIGS) map.set(config.key, []);
		for (const row of sources) {
			if (!map.has(row.docType)) map.set(row.docType, []);
			map.get(row.docType)?.push(row);
		}
		return map;
	}, [sources]);

	const tableRows = docsByType.get(activeDocType) || [];
	const activeSources = sourcesByType.get(activeDocType) || [];

	const stats = useMemo(() => ([
		{
			label: 'Uploaded files',
			value: isLoading ? null : activeSources.length,
			helper: `${monthLabel(month)} · ${activeConfig?.shortTitle || 'docs'}`,
			color: 'brand.500',
			icon: <FileIcon boxSize={5} />,
			art: <CalendarArt />,
		},
		{
			label: activeConfig?.isGlobal ? 'Coverage' : 'Locations ready',
			value: isLoading ? null : (activeConfig?.isGlobal ? 'All' : tableRows.length),
			helper: activeConfig?.isGlobal ? 'Same PDF every location' : (activeConfig?.title || 'This document'),
			color: 'blue.500',
			icon: <PeopleIcon boxSize={5} />,
			art: <PeopleArt palette="brand" />,
		},
		{
			label: 'Pages attached',
			value: isLoading
				? null
				: (activeConfig?.isGlobal
					? activeSources.reduce((sum, row) => sum + (row.pageCount || 0), 0)
					: tableRows.reduce((sum, row) => sum + row.pageCount, 0)),
			helper: 'For Get all documents',
			color: 'green.500',
			icon: <WalletIcon boxSize={5} />,
			art: <WalletArt />,
		},
	]), [activeConfig?.isGlobal, activeConfig?.shortTitle, activeConfig?.title, activeSources, isLoading, month, tableRows]);

	return (
		<Stack spacing={5}>
			<PageHeader
				eyebrow="Documents"
				title="Statutory PDFs"
				description="Bank, ECR, ESIC, payment receipt, PF challan, ESIC transaction details, and optional extras for one payroll month — feeds location Get all documents."
			/>

			<FilterBar>
				<FilterField label="Quick month" flex={{ base: '1 1 100%', md: '0 0 auto' }}>
					<MonthPresetBar month={month} onChange={setMonth} />
				</FilterField>
				<FilterField label="Month" flex={{ base: '1 1 100%', md: '0 0 200px' }}>
					<FilterInput
						aria-label="Payroll month"
						type="month"
						value={month}
						max={monthValue(new Date())}
						onChange={(event) => {
							if (!event.target.value) return;
							setMonth(event.target.value);
						}}
					/>
				</FilterField>
				<FilterField label="Selected" flex={{ base: '1 1 100%', md: '0 0 auto' }}>
					<Flex h="40px" align="center" gap={2} px={3} bg="brand.50" border="1px solid" borderColor="brand.100" borderRadius="10px">
						<CalendarIcon color="brand.500" boxSize={3.5} />
						<Text fontSize="sm" fontWeight="700" color="brand.700">{monthLabel(month)}</Text>
					</Flex>
				</FilterField>
			</FilterBar>

			<StatStrip items={stats} />

			<Tabs variant="unstyled" index={tabIndex} onChange={setTabIndex} isLazy>
				<ScrollableNav>
					<TabList gap={1} display="inline-flex" w="max-content" minW="100%">
						{DOC_CONFIGS.map((config) => {
							const readyCount = (sourcesByType.get(config.key) || []).length;
							return (
								<SectionTab
									key={config.key}
									icon={config.icon}
									badge={readyCount > 0 ? (
										<Badge borderRadius="full" px={2} colorScheme="green" fontSize="10px">{readyCount}</Badge>
									) : undefined}
								>
									{config.shortTitle}
								</SectionTab>
							);
						})}
						<SectionTab
							icon={<WalletIcon boxSize={4} />}
							badge={bankTxCount > 0 ? (
								<Badge borderRadius="full" px={2} colorScheme="brand" fontSize="10px">{bankTxCount}</Badge>
							) : undefined}
						>
							Bank Data
						</SectionTab>
					</TabList>
				</ScrollableNav>


				<TabPanels>
					{DOC_CONFIGS.map((config) => (
						<TabPanel key={config.key} px={0} pt={4}>
							<DocTypeSection
								config={config}
								month={month}
								sources={sourcesByType.get(config.key) || []}
								attachedRows={docsByType.get(config.key) || []}
								isLoading={isLoading}
								onChanged={() => setReloadKey((value) => value + 1)}
							/>
						</TabPanel>
					))}
					<TabPanel px={0} pt={4}>
						<BankTransactionsSection
							month={month}
							reloadKey={reloadKey}
							onCountChange={setBankTxCount}
						/>
					</TabPanel>
				</TabPanels>
			</Tabs>
		</Stack>
	);
}

export default StatutoryDocumentsPage;
