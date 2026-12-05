import { Box, Flex, Stack, Text } from '@chakra-ui/react';
import { keyframes } from '@emotion/react';
import { useEffect, useMemo, useState } from 'react';

const floatDoc = keyframes`
	0%, 100% { transform: translateY(0) rotate(-4deg); }
	50% { transform: translateY(-10px) rotate(4deg); }
`;

const riseSheet = keyframes`
	0% { opacity: 0; transform: translateY(18px) scale(0.92); }
	20% { opacity: 1; }
	80% { opacity: 1; transform: translateY(-22px) scale(1); }
	100% { opacity: 0; transform: translateY(-34px) scale(0.96); }
`;

const pulseRing = keyframes`
	0% { transform: scale(0.85); opacity: 0.55; }
	70% { transform: scale(1.35); opacity: 0; }
	100% { transform: scale(1.35); opacity: 0; }
`;

const shimmerBar = keyframes`
	0% { background-position: 200% 0; }
	100% { background-position: -200% 0; }
`;

export const DEFAULT_UPLOAD_STAGES = [
	'Uploading file…',
	'Processing…',
	'Reading contents…',
	'Almost done…',
] as const;

function formatUploadSize(bytes: number) {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function badgeForFiles(files: File[]) {
	const names = files.map((file) => file.name.toLowerCase());
	const allPdf = names.length > 0 && names.every((name) => name.endsWith('.pdf'));
	const allExcel = names.length > 0 && names.every((name) => (
		name.endsWith('.xlsx') || name.endsWith('.xls') || name.endsWith('.csv')
	));
	const allImage = names.length > 0 && names.every((name) => (
		name.endsWith('.png') || name.endsWith('.jpg') || name.endsWith('.jpeg') || name.endsWith('.webp')
	));
	if (allPdf) return 'PDF';
	if (allExcel) return 'XLS';
	if (allImage) return 'IMG';
	return 'FILE';
}

export type FileUploadAnimationProps = {
	files?: File[];
	title?: string;
	stages?: readonly string[];
	minH?: string | number;
};

function FileUploadAnimation({
	files = [],
	title = 'Uploading',
	stages = DEFAULT_UPLOAD_STAGES,
	minH = '220px',
}: FileUploadAnimationProps) {
	const [stageIndex, setStageIndex] = useState(0);
	const badge = useMemo(() => badgeForFiles(files), [files]);
	const stageList = stages.length ? stages : DEFAULT_UPLOAD_STAGES;

	useEffect(() => {
		setStageIndex(0);
		const timer = window.setInterval(() => {
			setStageIndex((current) => (current + 1) % stageList.length);
		}, 1800);
		return () => window.clearInterval(timer);
	}, [stageList]);

	return (
		<Flex
			direction="column"
			align="center"
			justify="center"
			gap={3}
			px={5}
			py={6}
			minH={minH}
			borderRadius="lg"
			border="1px solid"
			borderColor="brand.100"
			bg="linear-gradient(180deg, #EEF2FF 0%, #FFFFFF 55%, #F8FAFC 100%)"
			position="relative"
			overflow="hidden"
			aria-busy="true"
			aria-live="polite"
		>
			<Box
				position="absolute"
				inset={0}
				opacity={0.55}
				pointerEvents="none"
				sx={{
					backgroundImage: 'radial-gradient(circle at 20% 20%, rgba(99,102,241,0.12), transparent 42%), radial-gradient(circle at 80% 0%, rgba(56,189,248,0.12), transparent 36%)',
				}}
			/>

			<Flex position="relative" w="88px" h="88px" align="center" justify="center" mb={1}>
				<Box
					position="absolute"
					w="72px"
					h="72px"
					borderRadius="full"
					border="2px solid"
					borderColor="brand.200"
					animation={`${pulseRing} 1.8s ease-out infinite`}
				/>
				<Box
					position="absolute"
					w="72px"
					h="72px"
					borderRadius="full"
					border="2px solid"
					borderColor="cyan.200"
					animation={`${pulseRing} 1.8s ease-out 0.6s infinite`}
				/>
				<Flex
					position="relative"
					zIndex={1}
					w="56px"
					h="68px"
					borderRadius="10px"
					bg="white"
					border="1px solid"
					borderColor="brand.200"
					boxShadow="0 10px 24px rgba(79, 70, 229, 0.18)"
					align="center"
					justify="center"
					animation={`${floatDoc} 1.6s ease-in-out infinite`}
				>
					<Box
						position="absolute"
						top={0}
						right={0}
						w={0}
						h={0}
						borderStyle="solid"
						borderWidth="0 14px 14px 0"
						borderColor="transparent #C7D2FE transparent transparent"
					/>
					<Text fontSize="10px" fontWeight="800" color="brand.600" letterSpacing="0.08em">
						{badge}
					</Text>
				</Flex>
				{[0, 1, 2].map((index) => (
					<Box
						key={index}
						position="absolute"
						bottom="6px"
						left="50%"
						ml="-10px"
						w="20px"
						h="14px"
						borderRadius="3px"
						bg="white"
						border="1px solid"
						borderColor="brand.100"
						opacity={0}
						animation={`${riseSheet} 2.1s ease-in-out ${index * 0.45}s infinite`}
						pointerEvents="none"
					/>
				))}
			</Flex>

			<Stack spacing={1} textAlign="center" zIndex={1} maxW="280px">
				<Text fontSize="sm" fontWeight="800" color="slate.900">
					{title}
				</Text>
				<Text fontSize="xs" fontWeight="600" color="brand.600">
					{stageList[stageIndex] || stageList[0]}
				</Text>
			</Stack>

			<Box
				w="100%"
				maxW="240px"
				h="6px"
				borderRadius="full"
				overflow="hidden"
				bg="slate.100"
				zIndex={1}
			>
				<Box
					h="100%"
					w="100%"
					borderRadius="full"
					sx={{
						backgroundImage: 'linear-gradient(90deg, #6366F1 0%, #22D3EE 45%, #6366F1 90%)',
						backgroundSize: '200% 100%',
						animation: `${shimmerBar} 1.4s linear infinite`,
					}}
				/>
			</Box>

			{files.length ? (
				<Stack spacing={1.5} w="100%" maxW="280px" zIndex={1} mt={1}>
					{files.slice(0, 3).map((file) => (
						<Flex
							key={`${file.name}-${file.size}`}
							align="center"
							gap={2}
							px={2.5}
							py={1.5}
							borderRadius="8px"
							bg="white"
							border="1px solid"
							borderColor="slate.200"
						>
							<Box
								w="7px"
								h="7px"
								borderRadius="full"
								bg="brand.500"
								flexShrink={0}
								sx={{ animation: `${pulseRing} 1.2s ease-out infinite`, transformOrigin: 'center' }}
							/>
							<Text fontSize="11px" fontWeight="600" color="slate.700" noOfLines={1} flex="1" minW={0}>
								{file.name}
							</Text>
							<Text fontSize="10px" color="slate.400" flexShrink={0}>
								{formatUploadSize(file.size)}
							</Text>
						</Flex>
					))}
					{files.length > 3 ? (
						<Text fontSize="10px" color="slate.500" textAlign="center">
							+{files.length - 3} more file{files.length - 3 === 1 ? '' : 's'}
						</Text>
					) : null}
				</Stack>
			) : null}
		</Flex>
	);
}

export default FileUploadAnimation;
