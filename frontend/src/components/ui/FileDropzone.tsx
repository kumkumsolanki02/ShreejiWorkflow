import { Box, Button, Flex, HStack, Icon, Stack, Text, VisuallyHiddenInput } from '@chakra-ui/react';
import { useRef, useState, type DragEvent } from 'react';
import FileUploadAnimation from './FileUploadAnimation';
import { FileIcon, UploadIcon } from './icons';

type FileDropzoneBase = {
	accept: string;
	isDisabled?: boolean;
	/** Shows the shared upload animation instead of the dropzone. */
	isUploading?: boolean;
	/** Title shown inside the upload animation. */
	uploadingTitle?: string;
	/** Stage labels cycled during upload animation. */
	uploadingStages?: readonly string[];
	label: string;
	hint?: string;
	details?: string;
};

type SingleFileDropzoneProps = FileDropzoneBase & {
	multiple?: false;
	file: File | null;
	onFileSelect: (file: File) => void;
	onClear?: () => void;
	files?: never;
	onFilesChange?: never;
};

type MultiFileDropzoneProps = FileDropzoneBase & {
	multiple: true;
	files: File[];
	onFilesChange: (files: File[]) => void;
	file?: never;
	onFileSelect?: never;
	onClear?: never;
};

type FileDropzoneProps = SingleFileDropzoneProps | MultiFileDropzoneProps;

function formatSize(bytes: number) {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isAccepted(file: File, accept: string) {
	const name = file.name.toLowerCase();
	return accept
		.split(',')
		.map((type) => type.trim().toLowerCase())
		.some((type) => (type.startsWith('.') ? name.endsWith(type) : type.endsWith('/*') ? file.type.startsWith(type.slice(0, -1)) : file.type === type));
}

function SelectedFileRow({
	name,
	meta,
	isDisabled,
	onReplace,
	onRemove,
}: {
	name: string;
	meta: string;
	isDisabled?: boolean;
	onReplace?: () => void;
	onRemove?: () => void;
}) {
	return (
		<Flex
			align="center"
			gap={3}
			p={3}
			borderRadius="lg"
			border="1px solid"
			borderColor="brand.100"
			bg="brand.50"
			opacity={isDisabled ? 0.6 : 1}
		>
			<Flex flexShrink={0} align="center" justify="center" w="40px" h="40px" borderRadius="md" bg="white" color="brand.500" border="1px solid" borderColor="brand.100">
				<Icon as={FileIcon} boxSize={5} />
			</Flex>
			<Box flex="1" minW={0}>
				<Text fontSize="sm" fontWeight="600" color="slate.800" noOfLines={1} title={name}>{name}</Text>
				<Text fontSize="xs" color="slate.500" noOfLines={2}>{meta}</Text>
			</Box>
			{(onReplace || onRemove) ? (
				<HStack spacing={1} flexShrink={0}>
					{onReplace ? <Button size="sm" variant="outline" bg="white" isDisabled={isDisabled} onClick={onReplace}>Replace</Button> : null}
					{onRemove ? <Button size="sm" variant="ghost" colorScheme="red" isDisabled={isDisabled} onClick={onRemove}>Remove</Button> : null}
				</HStack>
			) : null}
		</Flex>
	);
}

function FileDropzone(props: FileDropzoneProps) {
	const {
		accept,
		isDisabled = false,
		isUploading = false,
		uploadingTitle,
		uploadingStages,
		label,
		hint,
		details,
		multiple = false,
	} = props;
	const inputRef = useRef<HTMLInputElement | null>(null);
	const [isDragging, setIsDragging] = useState(false);
	const [rejected, setRejected] = useState('');
	const formats = accept.split(',').map((type) => type.trim().replace(/^\./, '').toUpperCase()).join(', ');
	const selectedFiles: File[] = props.multiple ? props.files : (props.file ? [props.file] : []);
	const locked = isDisabled || isUploading;

	function openPicker() {
		if (!locked) inputRef.current?.click();
	}

	function applyFiles(list: File[]) {
		const accepted = list.filter((file) => isAccepted(file, accept));
		if (!accepted.length) {
			setRejected(`Use ${formats} files only.`);
			return;
		}
		setRejected('');
		if (multiple) {
			props.onFilesChange?.(accepted);
			return;
		}
		props.onFileSelect?.(accepted[0]);
	}

	function handleDrop(event: DragEvent<HTMLDivElement>) {
		event.preventDefault();
		setIsDragging(false);
		if (locked) return;
		applyFiles(Array.from(event.dataTransfer.files || []));
	}

	if (isUploading) {
		return (
			<FileUploadAnimation
				files={selectedFiles}
				title={uploadingTitle || label || 'Uploading'}
				stages={uploadingStages}
			/>
		);
	}

	return (
		<Box>
			<VisuallyHiddenInput
				ref={inputRef}
				type="file"
				aria-label={label}
				accept={accept}
				multiple={multiple}
				disabled={locked}
				onChange={(event) => {
					applyFiles(Array.from(event.target.files || []));
					event.target.value = '';
				}}
			/>
			{selectedFiles.length ? (
				<Stack spacing={2}>
					{selectedFiles.map((file, index) => (
						<SelectedFileRow
							key={`${file.name}-${file.size}-${index}`}
							name={file.name}
							meta={`${formatSize(file.size)}${details ? ` · ${details}` : ''}`}
							isDisabled={locked}
							onReplace={multiple && selectedFiles.length > 1 ? undefined : openPicker}
							onRemove={multiple
								? () => props.onFilesChange?.(selectedFiles.filter((_, i) => i !== index))
								: props.onClear}
						/>
					))}
					{multiple ? (
						<HStack>
							<Button size="sm" variant="outline" bg="white" borderColor="slate.200" isDisabled={locked} onClick={openPicker}>
								Add / replace
							</Button>
							<Button size="sm" variant="ghost" colorScheme="red" isDisabled={locked} onClick={() => props.onFilesChange?.([])}>
								Clear all
							</Button>
						</HStack>
					) : null}
				</Stack>
			) : (
				<Flex
					role="button"
					tabIndex={locked ? -1 : 0}
					aria-label={label}
					aria-disabled={locked}
					direction="column"
					align="center"
					justify="center"
					gap={2}
					px={6}
					py={7}
					textAlign="center"
					borderRadius="lg"
					border="2px dashed"
					borderColor={isDragging ? 'brand.500' : 'slate.200'}
					bg={isDragging ? 'brand.50' : 'white'}
					cursor={locked ? 'not-allowed' : 'pointer'}
					opacity={locked ? 0.6 : 1}
					transition="border-color 0.15s, background-color 0.15s"
					_hover={locked ? undefined : { borderColor: 'brand.500', bg: 'slate.50' }}
					_focusVisible={{ outline: 'none', borderColor: 'brand.500', boxShadow: '0 0 0 3px rgba(79, 70, 229, 0.25)' }}
					onClick={openPicker}
					onKeyDown={(event) => {
						if (event.key === 'Enter' || event.key === ' ') {
							event.preventDefault();
							openPicker();
						}
					}}
					onDragOver={(event) => {
						event.preventDefault();
						if (!locked) setIsDragging(true);
					}}
					onDragLeave={() => setIsDragging(false)}
					onDrop={handleDrop}
				>
					<Flex align="center" justify="center" w="48px" h="48px" borderRadius="full" bg="brand.50" color="brand.500">
						<Icon as={UploadIcon} boxSize={6} />
					</Flex>
					<Text fontSize="sm" color="slate.700">
						<Text as="span" fontWeight="700" color="brand.600">Click to upload</Text> or drag and drop
					</Text>
					<Text fontSize="xs" color="slate.500">{hint || formats}</Text>
				</Flex>
			)}
			{rejected ? <Text mt={2} fontSize="xs" color="red.500">{rejected}</Text> : null}
		</Box>
	);
}

export default FileDropzone;
