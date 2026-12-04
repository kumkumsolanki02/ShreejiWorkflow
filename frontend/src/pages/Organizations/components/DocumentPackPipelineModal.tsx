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
			display={{ base: 'none', md: 'flex' }}
			align="center"
			justify="center"
			px={0.5}
			flexShrink={0}
			color={active ? 'cyan.500' : completed ? 'brand.500' : 'slate.300'}
			animation={active ? `${arrowFlow} 0.9s ease-in-out infinite` : undefined}
			transition="color 0.25s ease"
		>
			<svg width="18" height="14" viewBox="0 0 20 16" fill="none" aria-hidden="true">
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
		<Modal isOpen={isOpen} onClose={() => undefined} isCentered size="4xl" closeOnOverlayClick={false} closeOnEsc={false}>
			<ModalOverlay bg="rgba(15, 23, 42, 0.42)" backdropFilter="blur(6px)" />
			<ModalContent
				mx={{ base: 3, sm: 4 }}
				my={{ base: 4, sm: 6 }}
				maxW="760px"
				maxH="90vh"
				overflowY="auto"
				borderRadius="2xl"
				bg="white"
				boxShadow="0 25px 60px rgba(15, 23, 42, 0.18)"
				border="1px solid"
				borderColor="slate.100"
			>
				<ModalBody px={{ base: 4, sm: 6, md: 8 }} py={{ base: 5, md: 7 }}>
					<VStack spacing={{ base: 5, md: 6 }} align="stretch">
						<VStack spacing={1} textAlign="center">
							<Text fontSize="xs" fontWeight="700" letterSpacing="0.12em" textTransform="uppercase" color="brand.600">
								{action === 'print' ? 'Preparing Print Pack' : 'Building Combined PDF'}
							</Text>
							<Text fontSize={{ base: 'md', md: 'lg' }} fontWeight="800" color="slate.900">
								{progressText || 'Converting & merging documents…'}
							</Text>
						</VStack>

						{/* Responsive glowing document conversion workflow (never clips on desktop or mobile) */}
						<Box
							display={{ base: 'grid', md: 'flex' }}
							gridTemplateColumns={{ base: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(3, minmax(0, 1fr))' }}
							flexWrap={{ md: 'wrap' }}
							justifyContent={{ md: 'center' }}
							alignItems="center"
							rowGap={{ base: 3, md: 5 }}
							columnGap={{ base: 3, md: 1.5 }}
							py={{ base: 2, md: 3 }}
							px={{ base: 1, md: 2 }}
						>
							{items.map((item, idx) => {
								const status = stepStatuses[item.key] || 'pending';
								const isActive = status === 'processing' || activeKey === item.key;
								const isDone = status === 'done';
								const isSkipped = status === 'skipped';
								const showArrow = idx < items.length - 1 && idx % 4 !== 3;

								return (
									<HStack
										key={item.key}
										spacing={{ base: 0, md: 1.5 }}
										justify="center"
										flexShrink={0}
										w={{ base: '100%', md: 'auto' }}
									>
										<Box position="relative" p="6px" w={{ base: '100%', md: 'auto' }}>
											{/* Rotating glowing cyan-indigo halo ring on active card */}
											{isActive ? (
												<Box
													position="absolute"
													inset="0px"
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
												w={{ base: '100%', md: '116px' }}
												h={{ base: '92px', md: '106px' }}
												px={2.5}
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
												transform={isActive ? { base: 'scale(1.03)', md: 'scale(1.06)' } : 'scale(1)'}
												opacity={status === 'pending' ? 0.8 : 1}
												transition="all 0.25s ease"
												position="relative"
											>
												{/* Step number badge (top-left) */}
												<Text
													position="absolute"
													top="6px"
													left="8px"
													fontFamily="mono"
													fontSize="9px"
													fontWeight="700"
													color={isActive ? 'brand.500' : 'slate.300'}
												>
													{String(idx + 1).padStart(2, '0')}
												</Text>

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
													w={{ base: '34px', md: '38px' }}
													h={{ base: '34px', md: '38px' }}
													borderRadius="11px"
													align="center"
													justify="center"
													mb={1.5}
													bg={isActive ? 'brand.500' : isDone ? 'green.50' : 'brand.50'}
													color={isActive ? 'white' : isDone ? 'green.600' : 'brand.600'}
													transition="all 0.25s ease"
												>
													{item.icon}
												</Flex>

												{/* Title */}
												<Text
													fontSize={{ base: '11px', md: '11.5px' }}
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

										{showArrow ? (
											<DoubleChevron active={isActive} completed={isDone} />
										) : null}
									</HStack>
								);
							})}
						</Box>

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
