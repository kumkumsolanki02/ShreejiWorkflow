import { AttachmentIcon, CalendarIcon, DownloadIcon, TimeIcon } from '@chakra-ui/icons';
import { Stack, Tab, TabList, TabPanel, TabPanels, Tabs, Text } from '@chakra-ui/react';
import { useState } from 'react';
import { BuildingIcon, FileIcon, HeaderBreadcrumb, HeaderCard, HeaderDetail, MapPinIcon, PeopleIcon, SiteArt } from '../../../components/ui';
import type { OrganizationLocation, User } from '../../../types';
import AttendanceRegisterGrid from '../../Attendance/components/AttendanceRegisterGrid';
import AttendanceHistory from '../../Attendance/components/AttendanceHistory';
import OrganizationEmployeesPage from './OrganizationEmployeesPage';
import LocationPayrollPage from '../../Payroll/components/LocationPayrollPage';
import LocationInvoicePage from '../../Invoice/LocationInvoicePage';
import LocationEInvoicePage from './LocationEInvoicePage';
import LocationGetAllDocumentsPage from './LocationGetAllDocumentsPage';

type LocationWorkspacePageProps = {
	organization: User;
	location: OrganizationLocation;
	onBack: () => void;
};

const workspaceTabs = [
	{ label: 'Employees', icon: <PeopleIcon boxSize={4} /> },
	{ label: 'Attendance', icon: <CalendarIcon boxSize={3.5} /> },
	{ label: 'Attendance history', icon: <TimeIcon boxSize={3.5} /> },
	{ label: 'Payroll', icon: <Text as="span" fontSize="sm" fontWeight="700" lineHeight="1">₹</Text> },
	{ label: 'Invoice', icon: <FileIcon boxSize={4} /> },
	{ label: 'E-Invoice', icon: <AttachmentIcon boxSize={3.5} /> },
	{ label: 'Get all', icon: <DownloadIcon boxSize={3.5} /> },
];

function LocationWorkspacePage({ organization, location, onBack }: LocationWorkspacePageProps) {
	const organizationId = organization.id || organization._id;
	const missingId = <Text color="red.600">This organization has no valid ID.</Text>;
	const [isViewingEmployee, setIsViewingEmployee] = useState(false);
	const locationName = location.workName || location.name;
	const locationAddress = location.address || location.name;

	return (
		<Tabs variant="unstyled" isLazy>
			<Stack spacing={5}>
				<HeaderBreadcrumb display={isViewingEmployee ? 'none' : 'inline-flex'} parent="Locations" current={locationName} onBack={onBack} />

				<HeaderCard
					display={isViewingEmployee ? 'none' : 'block'}
					name={locationName}
					status={location.status}
					subtitle={[locationAddress, organization.email].filter(Boolean).join('  •  ')}
					art={<SiteArt />}
					details={(
						<>
							<HeaderDetail icon={<BuildingIcon boxSize={3.5} />} label="Organization" value={organization.organizationName} />
							<HeaderDetail icon={<Text as="span" fontSize="lg" fontWeight="700" lineHeight="1">#</Text>} label="PO number" value={location.opNumber} />
							<HeaderDetail
								icon={<PeopleIcon boxSize={3.5} />}
								label="Designations"
								value={(location.designations?.length ? location.designations.join(', ') : location.designation) || '—'}
								capitalize
							/>
							<HeaderDetail icon={<MapPinIcon boxSize={3.5} />} label="Address" value={locationAddress} />
						</>
					)}
					footer={(
						<TabList
							px={{ base: 2, md: 4 }}
							gap={{ base: 0, md: 2 }}
							borderTop="1px solid"
							borderColor="slate.100"
							overflowX="auto"
							sx={{ scrollbarWidth: 'none', '&::-webkit-scrollbar': { display: 'none' } }}
						>
							{workspaceTabs.map((tab) => (
								<Tab
									key={tab.label}
									position="relative"
									zIndex={0}
									h="52px"
									px={4}
									gap={2}
									flexShrink={0}
									fontSize="sm"
									fontWeight="500"
									color="slate.500"
									whiteSpace="nowrap"
									transition="color 0.15s"
									_hover={{ color: 'slate.900' }}
									_after={{
										content: '""',
										position: 'absolute',
										left: 3,
										right: 3,
										bottom: 0,
										h: '2px',
										borderRadius: '2px 2px 0 0',
										bg: 'transparent',
										transition: 'background 0.15s',
									}}
									_before={{
										content: '""',
										position: 'absolute',
										left: 0,
										right: 0,
										top: '7px',
										bottom: '7px',
										borderRadius: '10px',
										bg: 'transparent',
										transition: 'background 0.15s',
										zIndex: -1,
									}}
									_selected={{
										color: 'brand.600',
										fontWeight: '600',
										_before: { bg: 'brand.50' },
										_after: { bg: 'brand.500' },
									}}
								>
									{tab.icon}
									{tab.label}
								</Tab>
							))}
						</TabList>
					)}
				/>

				<TabPanels>
					<TabPanel p={0}>
						{organizationId ? <OrganizationEmployeesPage organizationId={organizationId} organizationName={locationName} location={location} onViewingChange={setIsViewingEmployee} /> : missingId}
					</TabPanel>
					<TabPanel p={0}>
						{organizationId ? <AttendanceRegisterGrid organizationId={organizationId} locationId={location.id} /> : missingId}
					</TabPanel>
					<TabPanel p={0}>
						{organizationId ? <AttendanceHistory organizationId={organizationId} locationId={location.id} /> : missingId}
					</TabPanel>
					<TabPanel p={0}>
						{organizationId ? <LocationPayrollPage organizationId={organizationId} locationId={location.id} /> : missingId}
					</TabPanel>
					<TabPanel p={0}>
						{organizationId ? <LocationInvoicePage organizationId={organizationId} locationId={location.id} /> : missingId}
					</TabPanel>
					<TabPanel p={0}>
						{organizationId ? (
							<LocationEInvoicePage
								organizationId={organizationId}
								locationId={location.id}
								locationName={locationName}
							/>
						) : missingId}
					</TabPanel>
					<TabPanel p={0}>
						{organizationId ? (
							<LocationGetAllDocumentsPage
								organizationId={organizationId}
								locationId={location.id}
								locationName={locationName}
								locationOpNumber={location.opNumber}
								locationWorkName={location.workName || location.name}
							/>
						) : missingId}
					</TabPanel>
				</TabPanels>
			</Stack>
		</Tabs>
	);
}

export default LocationWorkspacePage;
