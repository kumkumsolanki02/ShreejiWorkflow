import {
  Alert,
  AlertIcon,
  Box,
  Button,
  ListItem,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  OrderedList,
  Stack,
  Table,
  TableContainer,
  Tbody,
  Td,
  Text,
  Th,
  Thead,
  Tr,
} from '@chakra-ui/react';
import { useState } from 'react';
import ActionButton from '../../../components/ui/ActionButton';
import FileDropzone from '../../../components/ui/FileDropzone';
import { ApiError } from '../../../services/api';
import type { EmployeeImportResult } from '../../../services/employeeService';
import { downloadEmployeeImportTemplate } from '../utils/employeeImportTemplate';

type EmployeeImportDialogProps = {
  isOpen: boolean;
  organizationName?: string;
  /** When set, rows without Location in Excel are assigned to this site. */
  locationLabel?: string;
  onClose: () => void;
  onImport: (file: File) => Promise<EmployeeImportResult>;
};

function errorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function EmployeeImportDialog({ isOpen, organizationName, locationLabel, onClose, onImport }: EmployeeImportDialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<EmployeeImportResult | null>(null);
  const [error, setError] = useState('');
  const [isUploading, setIsUploading] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);

  function closeDialog() {
    if (isUploading) return;
    setFile(null);
    setResult(null);
    setError('');
    onClose();
  }

  async function downloadTemplate() {
    setIsDownloading(true);
    setError('');
    try {
      await downloadEmployeeImportTemplate();
    } catch (caught) {
      setError(errorMessage(caught, 'Unable to prepare the employee Excel template.'));
    } finally {
      setIsDownloading(false);
    }
  }

  async function upload() {
    if (!file) return;
    setIsUploading(true);
    setError('');
    setResult(null);
    try {
      setResult(await onImport(file));
      setFile(null);
    } catch (caught) {
      setError(errorMessage(caught, 'Unable to import employees from this file.'));
    } finally {
      setIsUploading(false);
    }
  }

  return (
    <Modal isOpen={isOpen} onClose={closeDialog} size="3xl" scrollBehavior="inside">
      <ModalOverlay bg="blackAlpha.600" backdropFilter="blur(3px)" />
      <ModalContent borderRadius="xl">
        <ModalHeader>
          <Text>Import employees from Excel</Text>
          <Text mt={0.5} fontSize="sm" fontWeight="400" color="slate.500">
            {organizationName && locationLabel
              ? `Imported employees are assigned to ${organizationName} · ${locationLabel} automatically. You can override Organization/Location per row in Excel.`
              : organizationName
                ? `Employees will be assigned to ${organizationName} automatically when Organization/Location are left blank in Excel.`
                : 'Fill the Organization and Location columns in Excel to automatically assign employees on upload.'}
          </Text>
        </ModalHeader>
        <ModalCloseButton isDisabled={isUploading} />
        <ModalBody>
          <Stack spacing={5}>
            <Box p={4} borderRadius="md" bg="brand.50" border="1px solid" borderColor="brand.100">
              <OrderedList spacing={1.5} fontSize="sm" color="slate.700">
                <ListItem>
                  Download the Excel template.{' '}
                  <Button variant="link" size="sm" colorScheme="brand" isLoading={isDownloading} loadingText="Preparing..." onClick={() => void downloadTemplate()}>
                    Download employee template
                  </Button>
                </ListItem>
                <ListItem>The "Employees" sheet starts with two yellow example rows that show how to fill it; they are ignored on upload. Add your employees below them, one per row. The "Help" sheet explains every column.</ListItem>
                <ListItem>Only Name of employee is required. Use the dropdowns for Organization, Location, Designation, Type of employment, Skill category, and Yes/No columns. Write dates as DD-MM-YYYY.</ListItem>
                <ListItem>
                  {organizationName && locationLabel
                    ? 'Save the file and upload it below — employees are added to this organization and location automatically. Fill Designation so it matches this site.'
                    : 'Save the file and upload it below — employees will be automatically assigned to their Organization and Location.'}
                </ListItem>
              </OrderedList>
            </Box>

            <FileDropzone
              label="Employee Excel file"
              accept=".xlsx,.xls,.csv"
              hint="Excel (XLSX, XLS) or CSV"
              file={file}
              isDisabled={isUploading}
              isUploading={isUploading}
              uploadingTitle="Importing employees"
              uploadingStages={['Uploading Excel…', 'Validating rows…', 'Creating employees…', 'Almost done…']}
              onFileSelect={(selected) => {
                setFile(selected);
                setResult(null);
                setError('');
              }}
              onClear={() => setFile(null)}
            />

            {error ? <Alert status="error" borderRadius="md"><AlertIcon />{error}</Alert> : null}

            {result ? (
              <Stack spacing={3}>
                <Alert status={result.failed.length === 0 ? 'success' : result.created > 0 ? 'warning' : 'error'} borderRadius="md">
                  <AlertIcon />
                  {`${result.created} of ${result.total} employee${result.total === 1 ? '' : 's'} added.`}
                  {result.failed.length > 0 ? ` ${result.failed.length} row${result.failed.length === 1 ? '' : 's'} skipped; fix them in Excel and upload only those rows again.` : ''}
                </Alert>
                {result.failed.length > 0 ? (
                  <TableContainer border="1px solid" borderColor="slate.100" borderRadius="md" maxH="320px" overflowY="auto">
                    <Table size="sm">
                      <Thead position="sticky" top={0} bg="white">
                        <Tr>
                          <Th fontSize="xs">Excel row</Th>
                          <Th fontSize="xs">Name</Th>
                          <Th fontSize="xs">Problem</Th>
                        </Tr>
                      </Thead>
                      <Tbody>
                        {result.failed.map((row) => (
                          <Tr key={row.row} bg="red.50">
                            <Td>{row.row}</Td>
                            <Td>{row.name || '-'}</Td>
                            <Td whiteSpace="normal">{row.message}</Td>
                          </Tr>
                        ))}
                      </Tbody>
                    </Table>
                  </TableContainer>
                ) : null}
              </Stack>
            ) : null}
          </Stack>
        </ModalBody>
        <ModalFooter gap={3}>
          <ActionButton tone="neutral" onClick={closeDialog} isDisabled={isUploading}>{result ? 'Done' : 'Cancel'}</ActionButton>
          <ActionButton onClick={() => void upload()} isLoading={isUploading} loadingText="Importing..." isDisabled={!file}>
            Upload and import
          </ActionButton>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

export default EmployeeImportDialog;
