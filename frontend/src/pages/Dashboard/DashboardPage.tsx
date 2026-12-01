import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Box,
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerOverlay,
  Flex,
  Heading,
  Stack,
  Text,
  useDisclosure,
} from '@chakra-ui/react';
import { getDashboardPath } from '../../app/authorization';
import AssistantWidget from '../../components/assistant/AssistantWidget';
import DashboardNavbar from '../../components/layout/DashboardNavbar';
import { AppShellSkeleton } from '../../components/ui';
import DashboardSidebar from '../../components/layout/DashboardSidebar';
import AttendanceWorkspacePage from '../Attendance/AttendanceWorkspacePage';
import AttendanceSheetPage from '../Attendance/components/AttendanceSheetPage';
import BankInvoicePage from '../BankInvoice/BankInvoicePage';
import OrganizationsPage from '../Organizations/OrganizationsPage';
import AdminPayrollPage from '../Payroll/AdminPayrollPage';
import StatutoryDocumentsPage from '../StatutoryDocuments/StatutoryDocumentsPage';
import api, { checkSession, getSessionUser } from '../../services/api';
import type { User, UserRole } from '../../types';
import EmployeesPage from '../Employees/EmployeesPage';
import SettingsPage from '../Settings/SettingsPage';
import TicketsPage from '../Tickets/TicketsPage';
import DashboardHome from './components/DashboardHome';

type DashboardPageProps = {
  role: UserRole;
};

function DashboardPage({ role }: DashboardPageProps) {
  const navigate = useNavigate();
  const sidebar = useDisclosure();
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('Dashboard');

  useEffect(() => {
    let isActive = true;

    async function loadDashboard() {
      const endpoint = role === 'admin' ? '/dashboard/admin' : '/dashboard';

      try {
        if (!(await getSessionUser())) throw new Error('No session for this tab.');
        const { data } = await api.get<{ user: User }>(endpoint);
        if (!isActive) return;

        if (data.user.role !== role) {
          navigate(getDashboardPath(data.user.role), { replace: true });
          return;
        }
        setUser(data.user);
      } catch {
        navigate('/login', { replace: true });
      } finally {
        if (isActive) setIsLoading(false);
      }
    }

    void loadDashboard();
    return () => {
      isActive = false;
    };
  }, [navigate, role]);

  useEffect(() => {
    function checkExpiry() {
      void checkSession();
    }

    const intervalId = window.setInterval(checkExpiry, 60_000);
    window.addEventListener('focus', checkExpiry);
    document.addEventListener('visibilitychange', checkExpiry);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', checkExpiry);
      document.removeEventListener('visibilitychange', checkExpiry);
    };
  }, []);

  if (isLoading || !user) {
    return <AppShellSkeleton />;
  }

  return (
    <Flex h="100vh" minH={0} overflow="hidden" bg="slate.50">
      <Box display={{ base: 'none', lg: 'block' }}>
        <DashboardSidebar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          userName={user.name || user.email}
          role={role}
        />
      </Box>
      <Drawer isOpen={sidebar.isOpen} placement="left" onClose={sidebar.onClose}>
        <DrawerOverlay />
        <DrawerContent maxW="280px">
          <DrawerBody p={0}>
            <DashboardSidebar
              activeTab={activeTab}
              onSelectTab={setActiveTab}
              onNavigate={sidebar.onClose}
              userName={user.name || user.email}
              role={role}
            />
          </DrawerBody>
        </DrawerContent>
      </Drawer>

      <Flex direction="column" flex="1" minW={0} minH={0}>
        <DashboardNavbar
          title={activeTab}
          userName={user.name || user.email}
          role={role}
          onOpenSidebar={sidebar.onOpen}
          onOpenTickets={() => setActiveTab('Issue reports')}
        />
        <Box
          as="main"
          flex="1"
          minH={0}
          overflowY="auto"
          px={{ base: 2, md: 3 }}
          py={{ base: 7, md: 8 }}
          sx={{ scrollbarWidth: 'none', '&::-webkit-scrollbar': { display: 'none' } }}
        >
          <Stack maxW="1200px" mx="auto" spacing={8}>
            {activeTab === 'Dashboard' ? (
              <DashboardHome user={user} role={role} onNavigate={setActiveTab} />
            ) : activeTab === 'Employees' ? (
              <EmployeesPage role={role} currentUserId={user.id || user._id} />
            ) : activeTab === 'Attendance' ? (
              <AttendanceWorkspacePage organizationId={user.id || user._id} />
            ) : role === 'organization' && activeTab === 'Attendance sheet' && (user.id || user._id) ? (
              <AttendanceSheetPage organizationId={(user.id || user._id) as string} />
            ) : activeTab === 'Issue reports' ? (
              <TicketsPage role={role} />
            ) : role === 'admin' && activeTab === 'Organizations' ? (
              <OrganizationsPage />
            ) : role === 'admin' && activeTab === 'Payroll' ? (
              <AdminPayrollPage />
            ) : role === 'admin' && activeTab === 'Bank invoice' ? (
              <BankInvoicePage />
            ) : role === 'admin' && activeTab === 'Statutory PDFs' ? (
              <StatutoryDocumentsPage />
            ) : role === 'admin' && activeTab === 'Settings' ? (
              <SettingsPage />
            ) : (
              <Box bg="white" border="1px solid" borderColor="slate.200" borderRadius="lg" boxShadow="sm" p={{ base: 5, md: 7 }}>
                <Heading size="sm" color="slate.900">{activeTab}</Heading>
                <Text mt={4} color="slate.600">{user.organizationName || user.email}</Text>
              </Box>
            )}
          </Stack>
        </Box>
      </Flex>
      {role === 'admin' ? <AssistantWidget /> : null}
    </Flex>
  );
}

export default DashboardPage;