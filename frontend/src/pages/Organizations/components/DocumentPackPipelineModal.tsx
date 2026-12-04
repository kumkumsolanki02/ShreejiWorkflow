import { CheckIcon } from '@chakra-ui/icons';
import {
	Box,
	Flex,
	HStack,
	Modal,
	ModalBody,
	ModalContent,
	ModalOverlay,
	Progress,
	Text,
	VStack,
} from '@chakra-ui/react';
import { keyframes } from '@emotion/react';
import type { ReactNode } from 'react';
import type { PackDocumentKey, PackStepStatus } from '../utils/locationDocumentsPack';

const pulseGlow = keyframes`
	0%, 100% {
		box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.75), 0 0 22px 4px rgba(56, 189, 248, 0.45), 0 10px 28px rgba(79, 70, 229, 0.18);
	}
	50% {
		box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.85), 0 0 34px 10px rgba(56, 189, 248, 0.6), 0 14px 36px rgba(79, 70, 229, 0.28);
	}
`;

const spinArc = keyframes`
	0% { transform: rotate(0deg); }
	100% { transform: rotate(360deg); }
`;

const arrowFlow = keyframes`
	0%, 100% { opacity: 0.35; transform: translateX(-2px); }
	50% { opacity: 1; transform: translateX(3px); }
`;

export type PipelineDocItem = {
	key: PackDocumentKey;
	title: string;
	icon: ReactNode;
};

type DocumentPackPipelineModalProps = {
	isOpen: boolean;
	action: 'download' | 'print' | null;
	items: PipelineDocItem[];
	stepStatuses: Partial<Record<PackDocumentKey, PackStepStatus>>;
	activeKey: PackDocumentKey | null;
	progressText: string;
};

function DoubleChevron({ active, completed }: { active: boolean; completed: boolean }) {
	return (
		<Flex
			align="center"
			justify="center"
			px={1}
			flexShrink={0}
			color={active ? 'cyan.500' : completed ? 'indigo.400' : 'blue.300'}
			animation={active ? `${arrowFlow} 0.9s ease-in-out infinite` : undefined}
			transition="color 0.25s ease"
		>
			<svg width="20" height="16" viewBox="0 0 20 16" fill="none" aria-hidden="true">
				<path
					d="M3 3L8 8L3 13"
					stroke="currentColor"
					strokeWidth="2.2"
					strokeLinecap="round"
					strokeLinejoin="round"
					opacity={active ? 1 : 0.75}
				/>
				<path
					d="M10 3L15 8L10 13"
					stroke="currentColor"
					strokeWidth="2.2"
					strokeLinecap="round"
					strokeLinejoin="round"
				/>
			</svg>
		</Flex>
	);
}

function DocumentPackPipelineModal({
	isOpen,
	action,
	items,
	stepStatuses,
	activeKey,
	progressText,
}: DocumentPackPipelineModalProps) {
	const total = items.length || 1;
	const finishedCount = items.filter((item) => {
		const st = stepStatuses[item.key];
		return st === 'done' || st === 'skipped';
	}).length;
	const percent = Math.min(100, Math.round((finishedCount / total) * 100));

	return (
		<Modal isOpen={isOpen} onClose={() => undefined} isCentered size="5xl" closeOnOverlayClick={false} closeOnEsc={false}>
			<ModalOverlay bg="rgba(15, 23, 42, 0.38)" backdropFilter="blur(6px)" />
			<ModalContent
				mx={4}
				borderRadius="2xl"
				bg="white"
				boxShadow="0 25px 60px rgba(15, 23, 42, 0.18)"
				border="1px solid"
				borderColor="slate.100"
				overflow="hidden"
			>
				<ModalBody px={{ base: 4, md: 8 }} py={{ base: 6, md: 8 }}>
					<VStack spacing={6} align="stretch">
						<VStack spacing={1} textAlign="center">
							<Text fontSize="xs" fontWeight="700" letterSpacing="0.12em" textTransform="uppercase" color="brand.600">
								{action === 'print' ? 'Preparing Print Pack' : 'Building Combined PDF'}
							</Text>
							<Text fontSize={{ base: 'md', md: 'lg' }} fontWeight="800" color="slate.900">
								{progressText || 'Converting & merging documents…'}
							</Text>
						</VStack>

						{/* Horizontal glowing document conversion workflow */}
						<Flex
							align="center"
							justify={{ base: 'flex-start', lg: 'center' }}
							overflowX="auto"
							py={5}
							px={2}
							gap={1}
							sx={{ scrollbarWidth: 'none' }}
						>
							{items.map((item, idx) => {
								const status = stepStatuses[item.key] || 'pending';
								const isActive = status === 'processing' || activeKey === item.key;
								const isDone = status === 'done';
								const isSkipped = status === 'skipped';

								return (
									<HStack key={item.key} spacing={1} flexShrink={0}>
										<Box position="relative" p="6px">
											{/* Rotating glowing cyan-indigo halo ring on active card */}
											{isActive ? (
												<Box
													position="absolute"
													inset="-3px"
													borderRadius="20px"
													pointerEvents="none"
													border="2px solid transparent"
													borderTopColor="cyan.400"
													borderBottomColor="brand.500"
													animation={`${spinArc} 1.6s linear infinite`}
													opacity={0.85}
												/>
											) : null}

											<Flex
												direction="column"
												align="center"
												justify="center"
												w={{ base: '92px', md: '104px' }}
												h={{ base: '96px', md: '106px' }}
												px={2}
												borderRadius="16px"
												bg={isActive ? 'linear-gradient(180deg, #ffffff 0%, #f0f9ff 100%)' : 'white'}
												border="1.5px solid"
												borderColor={
													isActive
														? 'cyan.400'
														: isDone
															? 'green.300'
															: isSkipped
																? 'orange.200'
																: 'slate.200'
												}
												boxShadow={
													isActive
														? undefined
														: isDone
															? '0 6px 18px rgba(34, 197, 94, 0.14)'
															: '0 6px 18px rgba(79, 70, 229, 0.08)'
												}
												animation={isActive ? `${pulseGlow} 1.5s ease-in-out infinite` : undefined}
												transform={isActive ? 'scale(1.07)' : 'scale(1)'}
												opacity={status === 'pending' ? 0.8 : 1}
												transition="all 0.25s ease"
												position="relative"
											>
												{/* Done check badge */}
												{isDone ? (
													<Flex
														position="absolute"
														top="-6px"
														right="-6px"
														w="20px"
														h="20px"
														borderRadius="full"
														bg="green.500"
														color="white"
														align="center"
														justify="center"
														boxShadow="0 2px 6px rgba(34, 197, 94, 0.45)"
													>
														<CheckIcon boxSize={2.5} />
													</Flex>
												) : null}

												{/* Icon */}
												<Flex
													w="38px"
													h="38px"
													borderRadius="11px"
													align="center"
													justify="center"
													mb={2}
													bg={isActive ? 'brand.500' : isDone ? 'green.50' : 'brand.50'}
													color={isActive ? 'white' : isDone ? 'green.600' : 'brand.600'}
													transition="all 0.25s ease"
												>
													{item.icon}
												</Flex>

												{/* Title */}
												<Text
													fontSize="11px"
													fontWeight="700"
													color={isActive ? 'slate.900' : 'slate.700'}
													textAlign="center"
													lineHeight="1.2"
													noOfLines={2}
												>
													{item.title}
												</Text>
											</Flex>
										</Box>

										{idx < items.length - 1 ? (
											<DoubleChevron active={isActive} completed={isDone} />
										) : null}
									</HStack>
								);
							})}
						</Flex>

						{/* Smooth progress bar */}
						<Box maxW="520px" mx="auto" w="100%">
							<Progress
								value={percent}
								size="xs"
								borderRadius="full"
								colorScheme="brand"
								bg="slate.100"
								hasStripe
								isAnimated
							/>
							<Flex justify="space-between" mt={1.5}>
								<Text fontSize="xs" color="slate.500">
									{finishedCount} of {items.length} documents processed
								</Text>
								<Text fontSize="xs" fontWeight="700" color="brand.600">
									{percent}%
								</Text>
							</Flex>
						</Box>
					</VStack>
				</ModalBody>
			</ModalContent>
		</Modal>
	);
}

export default DocumentPackPipelineModal;
