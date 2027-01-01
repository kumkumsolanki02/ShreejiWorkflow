import { DeleteIcon, DownloadIcon, ViewIcon } from '@chakra-ui/icons';
import {
	Alert,
	Badge,
	Box,
	Button,
	Flex,
	HStack,
	Modal,
	ModalBody,
	ModalCloseButton,
	ModalContent,
	ModalHeader,
	ModalOverlay,
	SimpleGrid,
	Skeleton,
	Stack,
	Text,
	useToast,
} from '@chakra-ui/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
	ConfirmDialog,
	ContentCard,
	FileDropzone,
	FileIcon,
	FilterBar,
	FilterField,
	FilterInput,
	IconAction,
} from '../../../components/ui';
import { ApiError } from '../../../services/api';
import {
	deleteLocationEInvoice,
	fetchStatutoryDocumentBlob,
	listStatutoryDocuments,
	uploadLocationEInvoice,
	type StatutoryLocationResult,
} from '../../../services/statutoryDocumentService';
import { downloadBlob } from '../../../utils/pdfOutput';

type LocationEInvoicePageProps = {
	organizationId: string;
	locationId: string;
	locationName?: string;
};

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const UPLOAD_ACCEPT = '.pdf,application/pdf';
const UPLOAD_HINT = 'Auto-uploads on choose / drop · Cloudinary · max 25 MB';
const UPLOAD_STAGES = [
	'Uploading PDF…',
	'Saving to Cloudinary…',
	'Reading pages…',
	'Linking to this location & month…',
	'Almost done…',
] as const;

function monthValue(date: Date) {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function previousMonth() {
	const today = new Date();
	return monthValue(new Date(today.getFullYear(), today.getMonth() - 1, 1));
}

function monthLabel(month: string) {
	const [year, num] = month.split('-').map(Number);
	if (!year || !num) return month;
	return `${MONTH_NAMES[num - 1] ?? ''} ${year}`;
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

function errorMessage(error: unknown, fallback: string) {
	return error instanceof ApiError ? error.message : fallback;
}

function SectionLabel({ children }: { children: ReactNode }) {
	return (
		<Text fontSize="11px" fontWeight="700" color="slate.500" letterSpacing="0.08em" textTransform="uppercase">
			{children}
		</Text>
	);
}

function MonthPresetBar({
	month,
	thisMonth,
	lastMonth,
	onChange,
}: {
	month: string;
	thisMonth: string;
	lastMonth: string;
	onChange: (value: string) => void;
}) {
	const presets = [
		{ label: 'This month', value: thisMonth },
		{ label: 'Last month', value: lastMonth },
	];
	return (
		<HStack spacing={1} p={1} h="40px" bg="white" border="1px solid" borderColor="slate.200" borderRadius="10px">
			{presets.map((preset) => {
				const isActive = preset.value === month;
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
						onClick={() => onChange(preset.value)}
					>
						{preset.label}
					</Button>
				);
			})}
		</HStack>
	);
}

function LocationEInvoicePage({ organizationId, locationId, locationName }: LocationEInvoicePageProps) {
	const toast = useToast();
	const [maxMonth] = useState(() => monthValue(new Date()));
	const [lastMonth] = useState(() => previousMonth());
	const [month, setMonth] = useState(() => previousMonth());
	const [document, setDocument] = useState<StatutoryLocationResult | null>(null);
	const [refreshToken, setRefreshToken] = useState(0);
	const [loadedKey, setLoadedKey] = useState('');
	const [loadError, setLoadError] = useState('');
	const [isUploading, setIsUploading] = useState(false);
	const [uploadingFile, setUploadingFile] = useState<File | null>(null);
	const [busyId, setBusyId] = useState('');
	const [pendingDelete, setPendingDelete] = useState<StatutoryLocationResult | null>(null);
	const [isDeleting, setIsDeleting] = useState(false);
	const [preview, setPreview] = useState<{ title: string; url: string } | null>(null);
	const activeMonthRef = useRef(month);

	useEffect(() => {
		activeMonthRef.current = month;
	}, [month]);

	function changeMonth(nextMonth: string) {
		if (!nextMonth || nextMonth === month) return;
		setMonth(nextMonth);
		setDocument(null);
		setLoadError('');
		setPendingDelete(null);
		closePreview();
	}

	const scopeKey = `${organizationId}|${locationId}|${month}|${refreshToken}`;
	const isLoading = Boolean(organizationId && locationId && month) && loadedKey !== scopeKey;

	useEffect(() => {
		if (!organizationId || !locationId || !month) return undefined;
		let cancelled = false;
		void listStatutoryDocuments({
			organizationId,
			locationId,
			month,
			docType: 'e_invoice',
		})
			.then((result) => {
				if (cancelled) return;
				const match = result.documents.find((row) => row.month === month && row.docType === 'e_invoice') || null;
				setDocument(match);
				setLoadError('');
			})
			.catch((error: unknown) => {
				if (cancelled) return;
				setDocument(null);
				setLoadError(errorMessage(error, 'Unable to load E-Invoice for this month.'));
			})
			.finally(() => {
				if (!cancelled) setLoadedKey(scopeKey);
			});
		return () => {
			cancelled = true;
		};
	}, [locationId, month, organizationId, scopeKey]);

	useEffect(() => () => {
		if (preview?.url) URL.revokeObjectURL(preview.url);
	}, [preview]);

	function closePreview() {
		setPreview((current) => {
			if (current?.url) URL.revokeObjectURL(current.url);
			return null;
		});
	}

	async function uploadFile(file: File) {
		if (!file || isUploading) return;
		const targetMonth = month;
		if (!targetMonth) {
			toast({ title: 'Choose a month first.', status: 'warning', position: 'top' });
			return;
		}
		if (file.size > MAX_FILE_BYTES) {
			toast({ title: 'File must be 25 MB or smaller.', status: 'warning', position: 'top' });
			return;
		}
		const hadDocument = Boolean(currentDoc);
		setUploadingFile(file);
		setIsUploading(true);
		try {
			const saved = await uploadLocationEInvoice({ organizationId, locationId, month: targetMonth, file });
			if (activeMonthRef.current === targetMonth && saved.month === targetMonth) {
				setDocument(saved);
				setRefreshToken((current) => current + 1);
			}
			toast({
				title: hadDocument ? 'E-Invoice replaced' : 'E-Invoice uploaded',
				description: `${monthLabel(targetMonth)} · ${file.name} attached for this location only.`,
				status: 'success',
				position: 'top',
				duration: 4000,
			});
		} catch (error) {
			toast({ title: errorMessage(error, 'Unable to upload E-Invoice.'), status: 'error', position: 'top' });
		} finally {
			setIsUploading(false);
			setUploadingFile(null);
		}
	}

	async function previewDocument(row: StatutoryLocationResult) {
		setBusyId(`preview-${row.id}`);
		try {
			const blob = await fetchStatutoryDocumentBlob({
				organizationId: row.organizationId,
				locationId: row.locationId,
				month: row.month,
				docType: 'e_invoice',
				fileName: row.fileName || `e-invoice-${row.month}.pdf`,
			});
			const url = URL.createObjectURL(blob);
			setPreview((current) => {
				if (current?.url) URL.revokeObjectURL(current.url);
				return { title: row.fileName || `E-Invoice · ${monthLabel(row.month)}`, url };
			});
		} catch (error) {
			toast({ title: errorMessage(error, 'Unable to preview this PDF.'), status: 'error', position: 'top' });
		} finally {
			setBusyId('');
		}
	}

	async function downloadDocument(row: StatutoryLocationResult) {
		setBusyId(`dl-${row.id}`);
		try {
			const blob = await fetchStatutoryDocumentBlob({
				organizationId: row.organizationId,
				locationId: row.locationId,
				month: row.month,
				docType: 'e_invoice',
				fileName: row.fileName || `e-invoice-${row.month}.pdf`,
			});
			downloadBlob(blob, row.fileName || `e-invoice-${row.month}.pdf`);
		} catch (error) {
			toast({ title: errorMessage(error, 'Unable to download this PDF.'), status: 'error', position: 'top' });
		} finally {
			setBusyId('');
		}
	}

	async function confirmDelete() {
		if (!pendingDelete) return;
		setIsDeleting(true);
		try {
			await deleteLocationEInvoice({
				organizationId: pendingDelete.organizationId,
				locationId: pendingDelete.locationId,
				month: pendingDelete.month,
			});
			setDocument(null);
			setRefreshToken((current) => current + 1);
			toast({
				title: 'E-Invoice deleted',
				description: `${pendingDelete.fileName || 'Upload'} removed for ${monthLabel(pendingDelete.month)}.`,
				status: 'success',
				position: 'top',
			});
			setPendingDelete(null);
		} catch (error) {
			toast({ title: errorMessage(error, 'Unable to delete this E-Invoice.'), status: 'error', position: 'top' });
		} finally {
			setIsDeleting(false);
		}
	}

	const currentDoc = !isLoading && document?.month === month ? document : null;

	return (
		<>
			<ContentCard
				noPadding
				icon={<FileIcon boxSize={4} />}
				title="E-Invoice"
				subtitle={`Unique monthly E-Invoice PDF for ${locationName || 'this location'}. Only attached to ${monthLabel(month)} Get all documents.`}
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
						<FilterField label="Quick month" flex={{ base: '1 1 100%', md: '0 0 auto' }}>
							<MonthPresetBar month={month} thisMonth={maxMonth} lastMonth={lastMonth} onChange={changeMonth} />
						</FilterField>
						<FilterField label="Month" flex={{ base: '1 1 100%', md: '0 0 190px' }}>
							<FilterInput
								aria-label="E-Invoice month"
								type="month"
								value={month}
								max={maxMonth}
								onChange={(event) => event.target.value && changeMonth(event.target.value)}
								isDisabled={isUploading}
							/>
						</FilterField>
						<FilterField label="Match rule" flex={{ base: '1 1 100%', md: '1 1 220px' }}>
							<Flex h="40px" align="center" px={3} bg="white" border="1px solid" borderColor="slate.200" borderRadius="10px">
								<Text fontSize="sm" color="slate.700" noOfLines={1}>
									Unique to this location &amp; month
								</Text>
							</Flex>
						</FilterField>
						<FilterField label="Format" flex={{ base: '1 1 100%', md: '0 0 auto' }}>
							<HStack spacing={1} h="40px">
								<Badge
									variant="outline"
									borderColor="slate.200"
									color="slate.600"
									bg="white"
									borderRadius="md"
									px={2}
									py={1}
									fontSize="10px"
								>
									PDF
								</Badge>
							</HStack>
						</FilterField>
					</FilterBar>
				)}
			>
				{loadError ? (
					<Box px={{ base: 4, md: 5 }} pt={4}>
						<Alert status="error" borderRadius="md">{loadError}</Alert>
					</Box>
				) : null}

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
						<Text mt={0.5} fontWeight="700" color="slate.900">{isLoading ? '…' : (currentDoc ? 1 : 0)}</Text>
					</Box>
					<Box minW="140px">
						<SectionLabel>Coverage</SectionLabel>
						<Text mt={0.5} fontWeight="700" color="slate.900">This location only</Text>
					</Box>
					<Box minW="100px">
						<SectionLabel>Pages</SectionLabel>
						<Text mt={0.5} fontWeight="700" color="slate.900">{isLoading ? '…' : (currentDoc?.pageCount || 0)}</Text>
					</Box>
					<Box minW="160px" flex="1">
						<SectionLabel>Retention</SectionLabel>
						<Text mt={0.5} color="slate.600">Auto-delete after 5 months</Text>
					</Box>
				</Flex>

				<SimpleGrid columns={{ base: 1, lg: 2 }} spacing={0}>
					<Box
						p={{ base: 4, md: 5 }}
						borderRight={{ base: 'none', lg: '1px solid' }}
						borderBottom={{ base: '1px solid', lg: 'none' }}
						borderColor="slate.100"
					>
						<SectionLabel>Upload</SectionLabel>
						<Text mt={1} mb={3} fontSize="sm" color="slate.500">
							{isUploading
								? 'Please wait — PDF is uploading and saving for this month.'
								: currentDoc
									? `Drop or choose a PDF to replace ${monthLabel(month)} E-Invoice.`
									: `Drop or choose a PDF for ${monthLabel(month)} — upload starts automatically.`}
						</Text>
						<FileDropzone
							accept={UPLOAD_ACCEPT}
							file={isUploading ? uploadingFile : null}
							onFileSelect={(file) => { void uploadFile(file); }}
							isUploading={isUploading}
							uploadingTitle="Uploading E-Invoice"
							uploadingStages={UPLOAD_STAGES}
							label={`Upload E-Invoice for ${monthLabel(month)}`}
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
									E-Invoice file ({monthLabel(month)})
								</Text>
							</Box>
							<Badge colorScheme={currentDoc ? 'green' : 'gray'} borderRadius="full" px={2.5} py={1}>
								{isLoading ? 'Loading…' : currentDoc ? '1 file' : '0 files'}
							</Badge>
						</Flex>

						<Box flex="1">
							{isLoading ? (
								<Stack p={{ base: 4, md: 5 }} spacing={2}>
									<Skeleton h="64px" borderRadius="md" />
								</Stack>
							) : currentDoc ? (
								<Flex
									px={{ base: 4, md: 5 }}
									py={3.5}
									gap={3}
									align="center"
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
										01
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
											<Text fontWeight="700" color="slate.900" noOfLines={1} title={currentDoc.fileName}>
												{currentDoc.fileName}
											</Text>
											<Badge variant="subtle" colorScheme="gray" borderRadius="sm" fontSize="10px">
												PDF
											</Badge>
											<Badge variant="subtle" colorScheme="green" borderRadius="full" fontSize="10px">
												Ready
											</Badge>
										</HStack>
										<Text fontSize="xs" color="slate.500" mt={0.5} noOfLines={1}>
											{formatSize(currentDoc.size)}
											{currentDoc.pageCount ? ` · ${currentDoc.pageCount} page${currentDoc.pageCount === 1 ? '' : 's'}` : ''}
											{currentDoc.updatedAt ? ` · ${formatUpdatedAt(currentDoc.updatedAt)}` : ''}
										</Text>
									</Box>
									<HStack spacing={1} flexShrink={0}>
										<IconAction
											label="Preview"
											icon={<ViewIcon />}
											tone="primary"
											isLoading={busyId === `preview-${currentDoc.id}`}
											isDisabled={Boolean(busyId) && busyId !== `preview-${currentDoc.id}`}
											onClick={() => void previewDocument(currentDoc)}
										/>
										<IconAction
											label="Download"
											icon={<DownloadIcon />}
											isLoading={busyId === `dl-${currentDoc.id}`}
											isDisabled={Boolean(busyId) && busyId !== `dl-${currentDoc.id}`}
											onClick={() => void downloadDocument(currentDoc)}
										/>
										<IconAction
											label="Delete"
											icon={<DeleteIcon />}
											tone="danger"
											isDisabled={Boolean(busyId)}
											onClick={() => setPendingDelete(currentDoc)}
										/>
									</HStack>
								</Flex>
							) : (
								<Flex flex="1" minH="200px" align="center" justify="center" p={6} textAlign="center">
									<Stack spacing={1} align="center">
										<Text fontWeight="700" fontSize="sm" color="slate.800">
											No E-Invoice for {monthLabel(month)}
										</Text>
										<Text fontSize="xs" color="slate.500">
											Upload a PDF on the left. Other months&apos; files are not shown here.
										</Text>
									</Stack>
								</Flex>
							)}
						</Box>
					</Box>
				</SimpleGrid>
			</ContentCard>

			<Modal isOpen={Boolean(preview)} onClose={closePreview} size="6xl" isCentered>
				<ModalOverlay />
				<ModalContent maxW="92vw" h="88vh" display="flex" flexDirection="column" overflow="hidden">
					<ModalHeader fontSize="md" pr={12} noOfLines={1}>
						{preview?.title}
					</ModalHeader>
					<ModalCloseButton />
					<ModalBody p={0} flex="1" bg="slate.100">
						{preview ? (
							<Box as="iframe" src={preview.url} title={preview.title} w="100%" h="100%" border="0" />
						) : null}
					</ModalBody>
				</ModalContent>
			</Modal>

			<ConfirmDialog
				isOpen={Boolean(pendingDelete)}
				title="Delete E-Invoice?"
				description={pendingDelete ? `Remove ${pendingDelete.fileName || 'E-Invoice'} for ${monthLabel(pendingDelete.month)} from Cloudinary and database?` : ''}
				confirmLabel="Delete"
				isLoading={isDeleting}
				onClose={() => setPendingDelete(null)}
				onConfirm={() => void confirmDelete()}
			/>
		</>
	);
}

export default LocationEInvoicePage;
