import { CalendarIcon, SettingsIcon } from '@chakra-ui/icons';
import {
  Avatar,
  AvatarBadge,
  Box,
  createIcon,
  Flex,
  HStack,
  IconButton,
  Image,
  Text,
  Tooltip,
  VStack,
} from '@chakra-ui/react';
import mainLogo from '../../assets/mainlogo.png';
import type { UserRole } from '../../types';
import { BuildingIcon, PeopleIcon, WalletIcon } from '../ui';
import DeveloperContact from './DeveloperContact';

type NavigationItem = {
  label: string;
  icon: typeof SettingsIcon;
  roles?: UserRole[];
  section: 'Workspace' | 'Administration';
};

type DashboardSidebarProps = {
  activeTab: string;
  onSelectTab: (tab: string) => void;
  onNavigate?: () => void;
  userName: string;
  role: UserRole;
};

const DashboardIcon = createIcon({
  displayName: 'DashboardIcon',
  viewBox: '0 0 24 24',
  path: <path fill="currentColor" d="M4 4h7v7H4V4Zm9 0h7v4h-7V4ZM4 13h7v7H4v-7Zm9-3h7v10h-7V10Z" />,
});

const BankIcon = createIcon({
  displayName: 'BankIcon',
  viewBox: '0 0 24 24',
  path: <path fill="currentColor" d="M12 2 2 7v2h20V7L12 2Zm-7 9v7h3v-7H5Zm5.5 0v7h3v-7h-3ZM16 11v7h3v-7h-3ZM2 20v2h20v-2H2Z" />,
});

const SheetIcon = createIcon({
  displayName: 'SheetIcon',
  viewBox: '0 0 24 24',
  path: <path fill="currentColor" d="M6 2h9l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm8 1.5V8h4.5L14 3.5ZM7 11v2h10v-2H7Zm0 4v2h10v-2H7Zm3-4v6h1.5v-6H10Zm4 0v6h1.5v-6H14Z" />,
});

const TicketIcon = createIcon({
  displayName: 'TicketIcon',
  viewBox: '0 0 24 24',
  path: <path fill="currentColor" d="M4 4h16a2 2 0 0 1 2 2v3a3 3 0 0 0 0 6v3a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-3a3 3 0 0 0 0-6V6a2 2 0 0 1 2-2Zm7 3v2h2V7h-2Zm0 4v6h2v-6h-2Z" />,
});

const navigation: NavigationItem[] = [
  { label: 'Dashboard', icon: DashboardIcon, section: 'Workspace' },
  { label: 'Organizations', icon: BuildingIcon, roles: ['admin'], section: 'Workspace' },
  { label: 'Employees', icon: PeopleIcon, section: 'Workspace' },
  { label: 'Attendance', icon: CalendarIcon, roles: ['organization'], section: 'Workspace' },
  { label: 'Attendance sheet', icon: SheetIcon, roles: ['organization'], section: 'Workspace' },
  { label: 'Issue reports', icon: TicketIcon, section: 'Workspace' },
  { label: 'Payroll', icon: WalletIcon, roles: ['admin'], section: 'Administration' },
  { label: 'Bank invoice', icon: BankIcon, roles: ['admin'], section: 'Administration' },
  { label: 'Statutory PDFs', icon: SheetIcon, roles: ['admin'], section: 'Administration' },
  { label: 'Settings', icon: SettingsIcon, roles: ['admin'], section: 'Administration' },
];

const sections: NavigationItem['section'][] = ['Workspace', 'Administration'];

function DashboardSidebar({ activeTab, onSelectTab, onNavigate, userName, role }: DashboardSidebarProps) {
  const items = navigation.filter(({ roles }) => !roles || roles.includes(role));

  function selectTab(tab: string) {
    onSelectTab(tab);
    onNavigate?.();
  }

  return (
    <Flex
      as="aside"
      direction="column"
      w="248px"
      minW="248px"
      h="100%"
      bg="white"
      borderRight="1px solid"
      borderColor="slate.200"
      overflowY="auto"
      sx={{ scrollbarWidth: 'none', '&::-webkit-scrollbar': { display: 'none' } }}
    >
      <HStack h="72px" px={5} spacing={3} flexShrink={0}>
        <Image src={mainLogo} alt="Shreeji Caretaker" boxSize="60px" objectFit="contain" flexShrink={0} borderRadius="md" />
        <Box minW={0}>
          <Text fontSize="md" fontWeight="800" color="slate.900" lineHeight="1.2" letterSpacing="-0.01em">Shreeji Caretaker</Text>
          <Text fontSize="xs" color="slate.500">People management</Text>
        </Box>
      </HStack>

      <Box mx={5} h="1px" bg="slate.100" />

      <Box flex="1" px={3} py={4}>
        {sections.map((section) => {
          const sectionItems = items.filter((item) => item.section === section);
          if (sectionItems.length === 0) return null;

          return (
            <Box key={section} mb={5}>
              <Text px={3} mb={2} fontSize="11px" fontWeight="700" color="slate.400" letterSpacing="0.08em" textTransform="uppercase">
                {section}
              </Text>
              <VStack align="stretch" spacing={1}>
                {sectionItems.map(({ label, icon: ItemIcon }) => {
                  const isActive = activeTab === label;

                  return (
                    <HStack
                      key={label}
                      as="button"
                      type="button"
                      role="group"
                      position="relative"
                      w="100%"
                      h="44px"
                      px={2}
                      spacing={3}
                      borderRadius="12px"
                      bg={isActive ? 'brand.50' : 'transparent'}
                      color={isActive ? 'brand.700' : 'slate.600'}
                      textAlign="left"
                      transition="all 0.15s ease"
                      _hover={{ bg: isActive ? 'brand.50' : 'slate.50', color: isActive ? 'brand.700' : 'slate.900' }}
                      _focusVisible={{ outline: 'none', boxShadow: '0 0 0 3px rgba(79,70,229,0.25)' }}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => selectTab(label)}
                    >
                      {isActive && (
                        <Box position="absolute" left="-12px" top="10px" bottom="10px" w="4px" borderRightRadius="full" bg="brand.500" />
                      )}
                      <Flex
                        w="30px"
                        h="30px"
                        flexShrink={0}
                        align="center"
                        justify="center"
                        borderRadius="9px"
                        bg={isActive ? 'brand.500' : 'slate.100'}
                        color={isActive ? 'white' : 'slate.500'}
                        boxShadow={isActive ? '0 4px 10px rgba(79, 70, 229, 0.3)' : 'none'}
                        transition="all 0.15s ease"
                        _groupHover={isActive ? undefined : { bg: 'white', color: 'brand.600', boxShadow: 'sm' }}
                      >
                        <ItemIcon boxSize={4} />
                      </Flex>
                      <Text flex="1" fontSize="sm" fontWeight={isActive ? '700' : '500'}>{label}</Text>
                    </HStack>
                  );
                })}
              </VStack>
            </Box>
          );
        })}
      </Box>

      <Box px={3} pb={4} flexShrink={0}>
        <HStack p={2.5} spacing={3} bg="slate.50" border="1px solid" borderColor="slate.100" borderRadius="14px">
          <Avatar size="sm" name={userName} bg="brand.100" color="brand.700" fontWeight="700">
            <AvatarBadge boxSize="0.9em" bg="green.400" borderColor="slate.50" />
          </Avatar>
          <Box flex="1" minW={0}>
            <Text fontSize="sm" fontWeight="700" color="slate.900" noOfLines={1} title={userName}>{userName}</Text>
            <Text fontSize="xs" color="slate.500">{role === 'admin' ? 'Administrator' : 'Organization'}</Text>
          </Box>
          {role === 'admin' && (
            <Tooltip label="Settings" hasArrow>
              <IconButton
                aria-label="Open settings"
                icon={<SettingsIcon boxSize={3.5} />}
                size="sm"
                variant="ghost"
                color="slate.400"
                _hover={{ bg: 'white', color: 'brand.600', boxShadow: 'sm' }}
                onClick={() => selectTab('Settings')}
              />
            </Tooltip>
          )}
        </HStack>
        <DeveloperContact mt={3} />
      </Box>
    </Flex>
  );
}

export default DashboardSidebar;
