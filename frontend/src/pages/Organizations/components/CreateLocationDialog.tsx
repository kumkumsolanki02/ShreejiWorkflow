import {
	Alert,
	AlertIcon,
	Badge,
	Box,
	Checkbox,
	HStack,
	Modal,
	ModalBody,
	ModalCloseButton,
	ModalContent,
	ModalFooter,
	ModalHeader,
	ModalOverlay,
	SimpleGrid,
	Stack,
	Text,
} from '@chakra-ui/react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ActionButton, FormInput, FormSection, FormSelect } from '../../../components/ui';
import type { CreateLocationInput } from '../../../services/locationService';
import type { OrganizationLocation, OrganizationPost, User } from '../../../types';

type CreateLocationDialogProps = {
	isOpen: boolean;
	isSaving: boolean;
	location: OrganizationLocation | null;
	organization: User | null;
	onClose: () => void;
	onSave: (input: CreateLocationInput) => Promise<boolean>;
};

const STATUS_OPTIONS = [
	{ value: 'active', label: 'Active' },
	{ value: 'disabled', label: 'Inactive' },
];

function sameName(left: string, right: string) {
	return left.trim().toLowerCase() === right.trim().toLowerCase();
}

function CreateLocationDialog({ isOpen, isSaving, location, organization, onClose, onSave }: CreateLocationDialogProps) {
	const [opNumber, setOpNumber] = useState('');
	const [employeeId, setEmployeeId] = useState('');
	const [loaReference, setLoaReference] = useState('');
	const [status, setStatus] = useState<OrganizationLocation['status']>('active');
	const [selectedWorkNames, setSelectedWorkNames] = useState<string[]>([]);
	const [formError, setFormError] = useState('');
	const isEditing = location !== null;
	const organizationAddress = (organization?.address || '').trim();
	const organizationPosts = useMemo(() => {
		const options: OrganizationPost[] = (organization?.posts || [])
			.filter((post) => post.workName && (post.designations || []).length > 0)
			.map((post) => ({ workName: post.workName, designations: [...post.designations] }));
		for (const post of location?.posts || []) {
			if (!post.workName || options.some((item) => sameName(item.workName, post.workName))) continue;
			options.push({ workName: post.workName, designations: [...(post.designations || [])] });
		}
		return options;
	}, [organization, location]);
	const hasNoPosts = organizationPosts.length === 0;

	const selectedPosts: OrganizationPost[] = useMemo(
		() => organizationPosts.filter((post) => selectedWorkNames.some((name) => sameName(name, post.workName))),
		[organizationPosts, selectedWorkNames],
	);
	const autoDesignations = useMemo(() => {
		const names: string[] = [];
		for (const post of selectedPosts) {
			for (const designation of post.designations) {
				if (!names.some((item) => sameName(item, designation))) names.push(designation);
			}
		}
		return names;
	}, [selectedPosts]);

	useEffect(() => {
		if (!isOpen) return;
		setOpNumber(location?.opNumber || '');
		setEmployeeId(location?.employeeId || '');
		setLoaReference(location?.loaReference || '');
		setStatus(location?.status || 'active');
		setFormError('');
		if (location) {
			const saved = (location.posts || []).map((post) => post.workName).filter(Boolean);
			if (saved.length > 0) {
				setSelectedWorkNames(saved);
			} else if (location.workName) {
				const matched = organizationPosts.find((post) => sameName(post.workName, location.workName.split(',')[0] || ''));
				setSelectedWorkNames(matched ? [matched.workName] : []);
			} else {
				setSelectedWorkNames([]);
			}
		} else {
			setSelectedWorkNames(organizationPosts.map((post) => post.workName));
		}
	}, [isOpen, location, organizationPosts]);

	function togglePost(workName: string, isChecked: boolean) {
		setSelectedWorkNames((current) => (
			isChecked
				? current.some((name) => sameName(name, workName)) ? current : [...current, workName]
				: current.filter((name) => !sameName(name, workName))
		));
	}

	async function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!organizationAddress) {
			setFormError('This organization has no address yet. Add an address on the organization first.');
			return;
		}
		if (hasNoPosts) {
			setFormError('This organization has no posts yet. Add posts on the organization first, then create locations.');
			return;
		}
		if (selectedWorkNames.length === 0) {
			setFormError('Select at least one organization post for this location.');
			return;
		}

		setFormError('');
		if (await onSave({
			opNumber: opNumber.trim(),
			employeeId: employeeId.trim(),
			loaReference: loaReference.trim(),
			name: organizationAddress,
			address: organizationAddress,
			status,
			posts: selectedWorkNames.map((workName) => ({ workName })),
		})) onClose();
	}

	return (
		<Modal isOpen={isOpen} onClose={onClose} size="2xl" closeOnEsc={!isSaving} closeOnOverlayClick={!isSaving} scrollBehavior="inside">
			<ModalOverlay bg="blackAlpha.600" backdropFilter="blur(3px)" />
			<ModalContent borderRadius="xl" overflow="hidden" boxShadow="0 24px 64px rgba(15, 23, 42, 0.2)">
				<ModalHeader pb={3} pr={12} borderBottom="1px solid" borderColor="slate.100">
					<Text fontSize="xl" fontWeight="800" color="slate.900">{isEditing ? 'Edit location' : 'Add location'}</Text>
					<Text mt={0.5} fontSize="sm" fontWeight="400" color="slate.500">
						One site — pick the organization posts that belong here. Every designation under those posts is included automatically.
					</Text>
				</ModalHeader>
				<ModalCloseButton top={5} right={5} borderRadius="md" isDisabled={isSaving} />
				<ModalBody py={5} bg="slate.50">
					<form id="location-form" onSubmit={(event) => void handleSubmit(event)}>
						<Stack spacing={5}>
							{formError ? (
								<Alert status="error" borderRadius="md">
									<AlertIcon />
									{formError}
								</Alert>
							) : null}

							<FormSection title="Site details">
								<Stack spacing={4}>
									<Box>
										<Text mb={1} fontSize="sm" fontWeight="600" color="slate.700">Address</Text>
										{organizationAddress ? (
											<Box px={4} py={3} bg="white" border="1px solid" borderColor="slate.200" borderRadius="md">
												<Text fontSize="sm" color="slate.800" whiteSpace="pre-wrap">{organizationAddress}</Text>
											</Box>
										) : (
											<Alert status="warning" borderRadius="md">
												<AlertIcon />
												No address on this organization yet. Edit the organization and add an address first.
											</Alert>
										)}
										<Text mt={1.5} fontSize="xs" color="slate.500">
											Taken from the organization — same address for every location at this org.
										</Text>
									</Box>
									<FormInput
										label="PO number"
										autoFocus
										maxLength={50}
										value={opNumber}
										onChange={(event) => setOpNumber(event.target.value)}
										placeholder="5200076637"
										helperText="Printed on the wage register and invoice (SAP PO)."
									/>
									<FormInput
										label="Employee ID"
										maxLength={50}
										value={employeeId}
										onChange={(event) => setEmployeeId(event.target.value)}
										placeholder="EMP-001"
										helperText="Printed at the bottom-left below the client invoice table."
									/>
									<FormInput
										label="LOA / GeM contract reference"
										maxLength={200}
										value={loaReference}
										onChange={(event) => setLoaReference(event.target.value)}
										placeholder="GEMC-511687787412439"
										helperText="Printed on the invoice breakup."
									/>
								</Stack>
							</FormSection>

							<FormSection
								title="Posts at this location"
								description="Same posts the organization was assigned. Tick every post for this site — designations come with each post automatically."
							>
								{hasNoPosts ? (
									<Alert status="warning" borderRadius="md">
										<AlertIcon />
										No posts on this organization yet. Edit the organization and add posts first.
									</Alert>
								) : (
									<Stack spacing={3}>
										<HStack justify="space-between" flexWrap="wrap" gap={2}>
											<Text fontSize="sm" color="slate.500">
												{autoDesignations.length === 0
													? 'Select posts to include their designations.'
													: `${autoDesignations.length} designation${autoDesignations.length === 1 ? '' : 's'} will apply at this location.`}
											</Text>
											{autoDesignations.length > 0 ? (
												<HStack spacing={1} flexWrap="wrap" justify="flex-end">
													{autoDesignations.map((name) => (
														<Badge key={name} colorScheme="brand" textTransform="none">{name}</Badge>
													))}
												</HStack>
											) : null}
										</HStack>
										{organizationPosts.map((post) => {
											const isSelected = selectedWorkNames.some((name) => sameName(name, post.workName));
											return (
												<Box
													key={post.workName}
													border="1px solid"
													borderColor={isSelected ? 'brand.200' : 'slate.200'}
													bg={isSelected ? 'white' : 'slate.50'}
													borderRadius="md"
													overflow="hidden"
												>
													<HStack px={4} py={3} justify="space-between" bg={isSelected ? 'brand.50' : undefined} align="flex-start">
														<Checkbox
															colorScheme="brand"
															isChecked={isSelected}
															onChange={(event) => togglePost(post.workName, event.target.checked)}
														>
															<Text fontSize="sm" fontWeight="600" color="slate.900">{post.workName}</Text>
														</Checkbox>
														<Text fontSize="xs" color="slate.500" whiteSpace="nowrap">
															{post.designations.length} designation{post.designations.length === 1 ? '' : 's'}
														</Text>
													</HStack>
													<Box px={4} py={3} borderTop="1px solid" borderColor="slate.100">
														<Text mb={2} fontSize="xs" fontWeight="700" color="slate.500" textTransform="uppercase" letterSpacing="0.04em">
															Designations (automatic)
														</Text>
														<SimpleGrid columns={{ base: 2, md: 3 }} spacing={2}>
															{post.designations.map((name) => (
																<Text
																	key={name}
																	fontSize="sm"
																	color={isSelected ? 'slate.800' : 'slate.400'}
																	fontWeight={isSelected ? '500' : '400'}
																>
																	{name}
																</Text>
															))}
														</SimpleGrid>
													</Box>
												</Box>
											);
										})}
									</Stack>
								)}
							</FormSection>

							<FormSection title="Status">
								<FormSelect
									label="Status"
									value={status}
									onChange={(event) => setStatus(event.target.value as OrganizationLocation['status'])}
									options={STATUS_OPTIONS}
								/>
							</FormSection>
						</Stack>
					</form>
				</ModalBody>
				<ModalFooter px={6} py={4} borderTop="1px solid" borderColor="slate.100" bg="white">
					<HStack spacing={3}>
						<ActionButton tone="neutral" onClick={onClose} isDisabled={isSaving}>Cancel</ActionButton>
						<ActionButton type="submit" form="location-form" isLoading={isSaving}>
							{isEditing ? 'Save changes' : 'Add location'}
						</ActionButton>
					</HStack>
				</ModalFooter>
			</ModalContent>
		</Modal>
	);
}

export default CreateLocationDialog;
