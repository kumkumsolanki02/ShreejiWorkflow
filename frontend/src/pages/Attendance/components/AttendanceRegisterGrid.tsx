import { AttachmentIcon, CalendarIcon, CheckCircleIcon, CheckIcon, DownloadIcon, EditIcon, NotAllowedIcon, TimeIcon } from '@chakra-ui/icons';
import {
  Alert,
  Box,
  Button,
  Flex,
  HStack,
  Select,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  useToast,
} from '@chakra-ui/react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AbsentArt,
  ActionButton,
  CalendarCheckArt,
  ChartArt,
  FilterBar,
  FilterField,
  FilterInput,
  FilterSelect,
  HourglassArt,
  Pagination,
  PeopleArt,
  PeopleIcon,
  PrintIcon,
  SearchInput,
  StatCard,
} from '../../../components/ui';
import { ApiError } from '../../../services/api';
import {
  bulkMarkAttendance,
  getAttendanceRegister,
  markAttendance,
  type AttendanceRegister,
  type AttendanceRegisterFilter,
  type AttendanceRegisterMark,
  type AttendanceRegisterRow,
  type AttendanceStatus,
} from '../../../services/attendanceService';
import { exportRegisterExcel, exportRegisterPdf } from '../utils/attendanceRegisterExport';
import { ATTENDANCE_STATUS_META, ATTENDANCE_STATUS_OPTIONS, REGISTER_MARK_META, presentTotal } from '../utils/attendanceStatus';
import AttendanceUploadDialog from './AttendanceUploadDialog';

type AttendanceRegisterGridProps = {
  organizationId: string;
  locationId: string;
  readOnly?: boolean;
};

const DEFAULT_PAGE_SIZE = 20;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
const CELL_SIZE = '30px';
const STICKY_SERIAL_WIDTH = 52;
const STICKY_NAME_WIDTH = 248;

function currentLocalDate() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function dayDate(month: string, day: number) {
  return `${month}-${String(day).padStart(2, '0')}`;
}

const markStyles = REGISTER_MARK_META;
const LEGEND_MARKS: AttendanceRegisterMark[] = ['P', 'A', 'HD', 'L', 'CL', 'SL', 'PL', 'WO', 'H', ''];
const LEAVE_MARKS = new Set<AttendanceRegisterMark>(['L', 'CL', 'SL', 'PL']);

type EditBrush = 'toggle' | AttendanceStatus;

type DayHeader = {
  day: number;
  weekday: string;
  isSunday: boolean;
  isToday: boolean;
};

function nextStatusFor(editBrush: EditBrush, currentMark: AttendanceRegisterMark): AttendanceStatus {
  if (editBrush !== 'toggle') return editBrush;
  return currentMark === 'P' ? 'absent' : 'present';
}

function stickyCell(left: number, width: number) {
  return {
    position: 'sticky' as const,
    left: `${left}px`,
    minW: `${width}px`,
    maxW: `${width}px`,
    zIndex: 2,
    bg: 'inherit',
  };
}

type RegisterRowProps = {
  row: AttendanceRegisterRow;
  month: string;
  lastEditableDay: number;
  isEditing: boolean;
  editBrush: EditBrush;
  savingDays: string;
  isFillingRow: boolean;
  onToggle: (employeeId: string, dayIndex: number, currentMark: AttendanceRegisterMark) => void;
  onFillRow: (row: AttendanceRegisterRow) => void;
};

const RegisterRow = memo(function RegisterRow({
  row,
  month,
  lastEditableDay,
  isEditing,
  editBrush,
  savingDays,
  isFillingRow,
  onToggle,
  onFillRow,
}: RegisterRowProps) {
  const countOf = (mark: AttendanceRegisterMark) => row.days.filter((value) => value === mark).length;
  const absent = countOf('A');
  const halfDays = countOf('HD');
  const leaves = row.days.filter((mark) => LEAVE_MARKS.has(mark)).length;
  const countableDays = row.stats ? row.stats.workingDays + row.stats.weeklyOffs + row.stats.holidays : 0;
  const workingDays = countableDays - countOf('WO') - countOf('H');
  const percentage = workingDays > 0 ? Math.round(((countOf('P') + halfDays * 0.5) / workingDays) * 100) : null;
  const saving = new Set(savingDays ? savingDays.split(',').map(Number) : []);

  return (
    <Box as="tr" bg="white" _hover={{ bg: 'slate.50' }}>
      <Box as="td" {...stickyCell(0, STICKY_SERIAL_WIDTH)} px={3} py={1.5} color="slate.500" borderBottom="1px solid" borderColor="slate.100">
        {row.serial}
      </Box>
      <Box as="td" {...stickyCell(STICKY_SERIAL_WIDTH, STICKY_NAME_WIDTH)} px={3} py={1.5} borderBottom="1px solid" borderRight="1px solid" borderColor="slate.100">
        <Flex align="center" justify="space-between" gap={2}>
          <Box minW={0}>
            <Text fontWeight="700" color="slate.900" fontSize="xs" textTransform="uppercase" noOfLines={1} title={row.name}>{row.name}</Text>
            {row.parentName ? <Text fontSize="10px" color="slate.400" noOfLines={1}>S/o {row.parentName}</Text> : null}
            {row.employeeStatus === 'disabled' ? (
              <Text fontSize="10px" color="red.500" noOfLines={1}>
                {row.disabledOn ? `Blocked from ${row.disabledOn}` : 'Blocked'}
              </Text>
            ) : null}
          </Box>
          {isEditing ? (
            <Button
              size="xs"
              variant="ghost"
              color="brand.600"
              px={2}
              h="24px"
              fontSize="11px"
              fontWeight="600"
              flexShrink={0}
              isLoading={isFillingRow}
              loadingText="…"
              aria-label={`Fill row for ${row.name}`}
              onClick={() => onFillRow(row)}
            >
              Fill row
            </Button>
          ) : null}
        </Flex>
      </Box>
      <Box as="td" px={3} py={1.5} fontSize="xs" color="slate.500" borderBottom="1px solid" borderColor="slate.100" whiteSpace="nowrap">
        {row.skillCategory || '—'}
      </Box>
      {row.days.map((mark, dayIndex) => {
        const isElapsed = dayIndex < lastEditableDay;
        const isBlocked = row.employeeStatus === 'disabled'
          && (!row.disabledOn || dayDate(month, dayIndex + 1) >= row.disabledOn);
        const isEditable = isEditing && isElapsed && !isBlocked;
        const isSaving = saving.has(dayIndex);
        const style = markStyles[mark];
        const title = !isElapsed
          ? 'Future date'
          : isBlocked
            ? `${row.name} is blocked`
            : isEditing
              ? `${row.name} · ${dayDate(month, dayIndex + 1)} · ${style.label} · click to mark ${ATTENDANCE_STATUS_META[nextStatusFor(editBrush, mark)].label}`
              : `${row.name} · ${dayDate(month, dayIndex + 1)} · ${style.label}`;
        return (
          <Box as="td" key={dayIndex} px={0.5} py={1.5} textAlign="center" borderBottom="1px solid" borderColor="slate.100">
            <Box
              as="button"
              type="button"
              title={title}
              aria-label={`${row.name} day ${dayIndex + 1}: ${style.label.toLowerCase()}`}
              disabled={!isEditable || isSaving}
              onClick={() => onToggle(row.employeeId, dayIndex, mark)}
              w={CELL_SIZE}
              h={CELL_SIZE}
              display="inline-flex"
              alignItems="center"
              justifyContent="center"
              borderRadius="6px"
              border="1px solid"
              borderColor={style.border}
              bg={style.bg}
              color={style.color}
              fontSize="xs"
              fontWeight="700"
              cursor={isEditable ? 'pointer' : isElapsed ? 'default' : 'not-allowed'}
              opacity={isElapsed ? (isSaving ? 0.5 : 1) : 0.35}
              outline={isEditable ? '1px dashed' : undefined}
              outlineColor="brand.100"
              outlineOffset="1px"
              transition="all 0.12s ease"
              _hover={isEditable ? { bg: style.hover, transform: 'scale(1.08)' } : undefined}
            >
              {mark || (isElapsed ? '·' : '')}
            </Box>
          </Box>
        );
      })}
      <Box as="td" px={3} textAlign="center" fontWeight="700" color="green.700" borderBottom="1px solid" borderLeft="1px solid" borderColor="slate.100">
        {row.totalPresent}
      </Box>
      <Box as="td" px={3} textAlign="center" fontWeight="700" color="red.600" borderBottom="1px solid" borderColor="slate.100">
        {absent}
      </Box>
      <Box as="td" px={3} textAlign="center" fontWeight="700" color="teal.700" borderBottom="1px solid" borderColor="slate.100">
        {halfDays}
      </Box>
      <Box as="td" px={3} textAlign="center" fontWeight="700" color="purple.700" borderBottom="1px solid" borderColor="slate.100">
        {leaves}
      </Box>
      <Box as="td" px={3} textAlign="center" fontWeight="700" color="blue.600" borderBottom="1px solid" borderColor="slate.100">
        {percentage === null ? '—' : `${percentage}%`}
      </Box>
    </Box>
  );
});

function AttendanceRegisterGrid({ organizationId, locationId, readOnly = false }: AttendanceRegisterGridProps) {
  const toast = useToast();
  const today = currentLocalDate();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [register, setRegister] = useState<AttendanceRegister | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refreshToken, setRefreshToken] = useState(0);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [rowFilter, setRowFilter] = useState<AttendanceRegisterFilter>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [savingCells, setSavingCells] = useState<Set<string>>(() => new Set());
  const [fillingRows, setFillingRows] = useState<Set<string>>(() => new Set());
  const [fillRowStatus, setFillRowStatus] = useState<AttendanceStatus>('present');
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<'pdf' | 'excel' | 'print' | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [editBrush, setEditBrush] = useState<EditBrush>('toggle');

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, category, rowFilter, month, pageSize]);

  useEffect(() => {
    let isActive = true;
    const controller = new AbortController();
    setIsLoading(true);
    setLoadError('');
    void getAttendanceRegister({
      organizationId,
      locationId,
      month,
      page,
      limit: pageSize,
      search: debouncedSearch,
      category,
      filter: rowFilter,
    }, controller.signal)
      .then((result) => {
        if (!isActive) return;
        setRegister(result);
        if (result.pagination && result.pagination.page !== page) setPage(result.pagination.page);
      })
      .catch((error: unknown) => {
        if (isActive && !controller.signal.aborted) setLoadError(errorMessage(error, 'Unable to load the attendance register.'));
      })
      .finally(() => {
        if (isActive) setIsLoading(false);
      });
    return () => {
      isActive = false;
      controller.abort();
    };
  }, [category, debouncedSearch, locationId, month, organizationId, page, pageSize, refreshToken, rowFilter]);

  const lastEditableDay = register?.elapsedDays ?? 0;
  const visibleRows = register?.rows || [];
  const pagination = register?.pagination;
  const summary = register?.summary;
  const attendanceRate = summary?.attendancePercentage !== undefined && summary.workingDays
    ? `${Math.round(summary.attendancePercentage)}%`
    : '—';
  const totalMarks = summary ? summary.present + summary.absent + summary.unmarked : 0;
  const markShare = (value?: number) => (totalMarks ? (value ?? 0) / totalMarks : null);
  const fullAttendanceTotal = summary ? Number((summary.present + (summary.halfDays ?? 0) * 0.5).toFixed(2)) : 0;

  const rowTotals = useMemo(() => {
    const dayCount = register?.daysInMonth ?? 0;
    const perDay = Array.from({ length: dayCount }, () => 0);
    let present = 0;
    let absent = 0;
    let halfDays = 0;
    let leaves = 0;
    let workingDays = 0;

    for (const row of register?.rows || []) {
      let rowWO = 0;
      let rowH = 0;
      row.days.forEach((mark, dayIndex) => {
        if (mark === 'P') perDay[dayIndex] += 1;
        else if (mark === 'HD') {
          perDay[dayIndex] += 0.5;
          halfDays += 1;
        } else if (mark === 'A') absent += 1;
        else if (LEAVE_MARKS.has(mark)) leaves += 1;
        else if (mark === 'WO') rowWO += 1;
        else if (mark === 'H') rowH += 1;
      });
      present += row.totalPresent;
      const countableDays = row.stats ? row.stats.workingDays + row.stats.weeklyOffs + row.stats.holidays : 0;
      workingDays += Math.max(0, countableDays - rowWO - rowH);
    }

    return {
      perDay: perDay.map((value) => (Number.isInteger(value) ? value : Number(value.toFixed(1)))),
      present: Number.isInteger(present) ? present : Number(present.toFixed(2)),
      absent,
      halfDays,
      leaves,
      percentage: workingDays > 0 ? Math.round((present / workingDays) * 100) : null,
    };
  }, [register?.daysInMonth, register?.rows]);

  const dayHeaders = useMemo((): DayHeader[] => {
    if (!register) return [];
    const [year, monthNumber] = month.split('-').map(Number);
    return Array.from({ length: register.daysInMonth }, (_, index) => {
      const date = new Date(year, monthNumber - 1, index + 1);
      return {
        day: index + 1,
        weekday: new Intl.DateTimeFormat(undefined, { weekday: 'narrow' }).format(date),
        isSunday: date.getDay() === 0,
        isToday: dayDate(month, index + 1) === today,
      };
    });
  }, [month, register, today]);

  function setRowMark(employeeId: string, dayIndex: number, mark: AttendanceRegisterMark, previous: AttendanceRegisterMark) {
    const count = (value: AttendanceRegisterMark, target: AttendanceRegisterMark) => (value === target ? 1 : 0);
    setRegister((current) => current && {
      ...current,
      summary: {
        ...current.summary,
        present: current.summary.present + count(mark, 'P') - count(previous, 'P'),
        absent: current.summary.absent + count(mark, 'A') - count(previous, 'A'),
        halfDays: (current.summary.halfDays ?? 0) + count(mark, 'HD') - count(previous, 'HD'),
        unmarked: current.summary.unmarked - (previous === '' && mark !== '' ? 1 : 0) + (previous !== '' && mark === '' ? 1 : 0),
      },
      rows: current.rows.map((row) => {
        if (row.employeeId !== employeeId) return row;
        const days = [...row.days];
        days[dayIndex] = mark;
        return {
          ...row,
          days,
          totalPresent: presentTotal(days),
        };
      }),
    });
  }

  async function toggleCell(employeeId: string, dayIndex: number, currentMark: AttendanceRegisterMark) {
    const key = `${employeeId}|${dayIndex}`;
    if (savingCells.has(key)) return;
    const nextStatus = nextStatusFor(editBrush, currentMark);
    const nextMark = ATTENDANCE_STATUS_META[nextStatus].code;
    if (nextMark === currentMark) return;
    setRowMark(employeeId, dayIndex, nextMark, currentMark);
    setSavingCells((current) => new Set(current).add(key));
    try {
      await markAttendance({ employeeId, date: dayDate(month, dayIndex + 1), status: nextStatus, organizationId, locationId });
    } catch (error) {
      setRowMark(employeeId, dayIndex, currentMark, nextMark);
      toast({ title: errorMessage(error, 'Unable to save attendance.'), status: 'error', position: 'top' });
    } finally {
      setSavingCells((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }

  const toggleCellRef = useRef(toggleCell);
  toggleCellRef.current = toggleCell;
  const handleToggle = useCallback((employeeId: string, dayIndex: number, currentMark: AttendanceRegisterMark) => {
    void toggleCellRef.current(employeeId, dayIndex, currentMark);
  }, []);

  async function fillEmployeeRow(row: AttendanceRegisterRow) {
    const status = fillRowStatus;
    if (fillingRows.has(row.employeeId)) return;
    const nextMark = ATTENDANCE_STATUS_META[status].code;
    const targets: { dayIndex: number; previousMark: AttendanceRegisterMark }[] = [];

    for (let dayIndex = 0; dayIndex < row.days.length; dayIndex += 1) {
      if (dayIndex >= lastEditableDay) continue;
      const dateStr = dayDate(month, dayIndex + 1);
      const isBlocked = row.employeeStatus === 'disabled' && (!row.disabledOn || dateStr >= row.disabledOn);
      if (isBlocked) continue;
      if (row.days[dayIndex] === nextMark) continue;
      targets.push({ dayIndex, previousMark: row.days[dayIndex] });
    }

    if (targets.length === 0) {
      toast({
        title: `All editable days for ${row.name} are already ${ATTENDANCE_STATUS_META[status].label}.`,
        status: 'info',
        position: 'top',
      });
      return;
    }

    setFillingRows((current) => new Set(current).add(row.employeeId));
    for (const { dayIndex, previousMark } of targets) {
      setRowMark(row.employeeId, dayIndex, nextMark, previousMark);
    }

    try {
      const result = await bulkMarkAttendance({
        organizationId,
        locationId,
        entries: targets.map(({ dayIndex }) => ({
          employeeId: row.employeeId,
          date: dayDate(month, dayIndex + 1),
          status,
          replace: true,
        })),
      });

      const applied = (result.saved || 0) + (result.updated || 0);
      if (result.skippedBlocked || result.skippedNotJoined || applied === 0) {
        setRefreshToken((current) => current + 1);
      }

      if (applied === 0) {
        toast({
          title: `No attendance saved for ${row.name}`,
          description: result.skippedNotJoined
            ? `Joining date is after these days (${result.skippedNotJoined} skipped). Fix Date of joining on the employee profile.`
            : 'Check joining date and future days.',
          status: 'warning',
          position: 'top',
        });
      } else {
        toast({
          title: `Filled ${applied} day${applied === 1 ? '' : 's'} as ${ATTENDANCE_STATUS_META[status].label} for ${row.name}`,
          description: result.skippedNotJoined
            ? `${result.skippedNotJoined} day${result.skippedNotJoined === 1 ? '' : 's'} skipped (before joining date).`
            : undefined,
          status: 'success',
          position: 'top',
        });
      }
    } catch (error) {
      for (const { dayIndex, previousMark } of targets) {
        setRowMark(row.employeeId, dayIndex, previousMark, nextMark);
      }
      toast({ title: errorMessage(error, 'Unable to fill row attendance.'), status: 'error', position: 'top' });
    } finally {
      setFillingRows((current) => {
        const next = new Set(current);
        next.delete(row.employeeId);
        return next;
      });
    }
  }

  const fillEmployeeRowRef = useRef(fillEmployeeRow);
  fillEmployeeRowRef.current = fillEmployeeRow;
  const handleFillRow = useCallback((row: AttendanceRegisterRow) => {
    void fillEmployeeRowRef.current(row);
  }, []);

  const savingDaysByEmployee = useMemo(() => {
    const byEmployee = new Map<string, number[]>();
    for (const key of savingCells) {
      const [employeeId, dayIndex] = key.split('|');
      byEmployee.set(employeeId, [...(byEmployee.get(employeeId) || []), Number(dayIndex)]);
    }
    return byEmployee;
  }, [savingCells]);

  async function exportRegister(format: 'pdf' | 'excel' | 'print') {
    setExportingFormat(format);
    try {
      const fullRegister = await getAttendanceRegister({ organizationId, locationId, month });
      if (format === 'pdf' || format === 'print') await exportRegisterPdf(fullRegister, format === 'print' ? 'print' : 'download');
      else await exportRegisterExcel(fullRegister);
    } catch (error) {
      toast({ title: errorMessage(error, 'Unable to export the attendance register.'), status: 'error', position: 'top' });
    } finally {
      setExportingFormat(null);
    }
  }

  return (
    <Stack spacing={4}>
      <SimpleGrid columns={{ base: 1, sm: 2, lg: 3, xl: 5 }} spacing={3}>
        <StatCard label="Employees" value={summary?.employees ?? 0} color="brand.500" icon={<PeopleIcon boxSize={5} />} helper="On this register" art={<PeopleArt palette="brand" />} isLoading={!summary} />
        <StatCard label="Present marks" value={summary?.present ?? 0} color="green.500" icon={<CheckCircleIcon />} helper="Of all days" share={markShare(summary?.present)} art={<CalendarCheckArt />} isLoading={!summary} />
        <StatCard label="Absent marks" value={summary?.absent ?? 0} color="red.500" icon={<NotAllowedIcon />} helper="Of all days" share={markShare(summary?.absent)} art={<AbsentArt />} isLoading={!summary} />
        <StatCard label="Not marked" value={summary?.unmarked ?? 0} color="orange.400" icon={<TimeIcon />} helper="Still pending" share={markShare(summary?.unmarked)} art={<HourglassArt />} isLoading={!summary} />
        <StatCard label="Attendance rate" value={attendanceRate} color="blue.500" icon={<CalendarIcon />} helper="Present (½ for half days) ÷ working days" art={<ChartArt />} isLoading={!summary} />
      </SimpleGrid>

      <Box bg="white" border="1px solid" borderColor="slate.200" borderRadius="lg" boxShadow="sm" overflow="hidden">
        <Flex
          direction={{ base: 'column', lg: 'row' }}
          justify="space-between"
          align={{ base: 'stretch', lg: 'center' }}
          gap={3}
          px={{ base: 3, md: 4 }}
          py={4}
          borderBottom="1px solid"
          borderColor="slate.100"
        >
          <HStack spacing={3}>
            <Flex w="40px" h="40px" borderRadius="md" bg="brand.50" color="brand.500" align="center" justify="center">
              <CalendarIcon />
            </Flex>
            <Box>
              <Text fontWeight="700" color="slate.900">Register of Attendance</Text>
              <Text fontSize="xs" color="slate.500">
                {register?.periodLabel || 'Monthly register'}
                {register?.location.name ? ` · ${register.location.name}` : ''}
              </Text>
            </Box>
          </HStack>
          <HStack flexWrap="wrap" spacing={2}>
            {!readOnly && (
              <>
                <Button
                  size="sm"
                  h="32px"
                  leftIcon={isEditing ? <CheckIcon boxSize={3} /> : <EditIcon />}
                  variant={isEditing ? 'solid' : 'outline'}
                  isDisabled={!summary?.employees}
                  onClick={() => setIsEditing((current) => !current)}
                >
                  {isEditing ? 'Done editing' : 'Edit attendance'}
                </Button>
                <ActionButton tone="neutral" size="sm" leftIcon={<AttachmentIcon />} onClick={() => setIsUploadOpen(true)}>
                  Upload
                </ActionButton>
              </>
            )}
            <ActionButton
              tone="neutral"
              size="sm"
              leftIcon={<DownloadIcon />}
              isLoading={exportingFormat === 'pdf'}
              isDisabled={!summary?.employees || Boolean(exportingFormat)}
              onClick={() => void exportRegister('pdf')}
            >
              PDF
            </ActionButton>
            <ActionButton
              tone="neutral"
              size="sm"
              leftIcon={<DownloadIcon />}
              isLoading={exportingFormat === 'excel'}
              isDisabled={!summary?.employees || Boolean(exportingFormat)}
              onClick={() => void exportRegister('excel')}
            >
              Excel
            </ActionButton>
            <ActionButton
              tone="neutral"
              size="sm"
              leftIcon={<PrintIcon boxSize={4} />}
              isLoading={exportingFormat === 'print'}
              isDisabled={!summary?.employees || Boolean(exportingFormat)}
              onClick={() => void exportRegister('print')}
            >
              Print
            </ActionButton>
          </HStack>
        </Flex>

        <FilterBar
          variant="inset"
          canClear={Boolean(search) || category !== 'all' || rowFilter !== 'all'}
          onClear={() => {
            setSearch('');
            setCategory('all');
            setRowFilter('all');
          }}
        >
          <FilterField label="Month" flex={{ base: '1 1 100%', md: '0 0 170px' }}>
            <FilterInput
              aria-label="Register month"
              type="month"
              value={month}
              max={today.slice(0, 7)}
              onChange={(event) => {
                if (!event.target.value) return;
                setMonth(event.target.value);
                setIsEditing(false);
              }}
            />
          </FilterField>
          <FilterField label="Search" flex={{ base: '1 1 100%', md: '1 1 240px' }} maxW={{ md: '380px' }}>
            <SearchInput value={search} onChange={setSearch} placeholder="Employee or parent name..." label="Search employees" />
          </FilterField>
          <FilterField label="Category">
            <FilterSelect
              label="Filter by category"
              value={category}
              onChange={setCategory}
              options={[{ value: 'all', label: 'All categories' }, ...(register?.categories || []).map((value) => ({ value, label: value }))]}
            />
          </FilterField>
          <FilterField label="Attendance">
            <FilterSelect<AttendanceRegisterFilter>
              label="Filter by attendance"
              value={rowFilter}
              onChange={setRowFilter}
              options={[
                { value: 'all', label: 'All employees' },
                { value: 'absent', label: 'Has absences' },
                { value: 'full', label: 'Fully present' },
                { value: 'unmarked', label: 'Has unmarked days' },
              ]}
            />
          </FilterField>
        </FilterBar>

        <HStack justify="space-between" flexWrap="wrap" px={{ base: 3, md: 4 }} py={2.5} fontSize="xs" color="slate.500">
          <HStack spacing={3} flexWrap="wrap">
            <Text>
              {pagination?.total ?? visibleRows.length} of {summary?.employees ?? 0} employees · Total attendance:{' '}
              <Text as="span" fontWeight="700" color="green.700">{fullAttendanceTotal}</Text>
              {' '}· {isEditing
                ? editBrush === 'toggle'
                  ? 'Click a cell to switch Present / Absent'
                  : `Click a cell to mark it ${ATTENDANCE_STATUS_META[editBrush].label}`
                : readOnly ? 'View only' : 'Click "Edit attendance" to make changes'}
            </Text>
            {isEditing ? (
              <HStack spacing={2} flexWrap="wrap">
                <Select
                  aria-label="Status applied when clicking a day"
                  size="sm"
                  w="auto"
                  fontSize="xs"
                  borderRadius="md"
                  bg="white"
                  value={editBrush}
                  onChange={(event) => setEditBrush(event.target.value as 'toggle' | AttendanceStatus)}
                >
                  <option value="toggle">Click toggles Present / Absent</option>
                  {ATTENDANCE_STATUS_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{`Click sets ${option.label}`}</option>
                  ))}
                </Select>
                <Select
                  aria-label="Status applied when clicking Fill row"
                  size="sm"
                  w="auto"
                  fontSize="xs"
                  borderRadius="md"
                  bg="white"
                  value={fillRowStatus}
                  onChange={(event) => setFillRowStatus(event.target.value as AttendanceStatus)}
                >
                  {ATTENDANCE_STATUS_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{`Fill row: ${option.label}`}</option>
                  ))}
                </Select>
              </HStack>
            ) : null}
          </HStack>
          <HStack spacing={3} flexWrap="wrap">
            {LEGEND_MARKS.map((mark) => (
              <HStack key={mark || 'empty'} spacing={1.5}>
                <Box w="14px" h="14px" borderRadius="4px" bg={markStyles[mark].bg} border="1px solid" borderColor={markStyles[mark].border} />
                <Text>{mark ? `${mark} ${markStyles[mark].label}` : markStyles[mark].label}</Text>
              </HStack>
            ))}
          </HStack>
        </HStack>

        {loadError ? (
          <Alert status="error">{loadError}</Alert>
        ) : isLoading ? (
          <Stack p={4} spacing={2}>
            {[0, 1, 2, 3, 4].map((item) => <Skeleton key={item} h="40px" borderRadius="md" />)}
          </Stack>
        ) : !summary?.employees ? (
          <Box py={12} textAlign="center">
            <Text fontWeight="600" color="slate.900">No employees at this site</Text>
            <Text fontSize="sm" color="slate.500">Add employees to this location to start the register.</Text>
          </Box>
        ) : visibleRows.length === 0 ? (
          <Box py={12} textAlign="center">
            <Text fontWeight="600" color="slate.900">No matching employees</Text>
            <Text fontSize="sm" color="slate.500">Try a different search or filter.</Text>
          </Box>
        ) : (
          <Box position="relative" overflowX="auto">
            <Box as="table" w="max-content" minW="100%" fontSize="sm" sx={{ borderCollapse: 'separate', borderSpacing: 0 }}>
              <Box as="thead">
                <Box as="tr" bg="slate.50" position="sticky" top={0} zIndex={3}>
                  <Box as="th" {...stickyCell(0, STICKY_SERIAL_WIDTH)} zIndex={4} px={3} py={2} textAlign="left" fontSize="xs" color="slate.500" borderBottom="1px solid" borderColor="slate.200">
                    S.No
                  </Box>
                  <Box as="th" {...stickyCell(STICKY_SERIAL_WIDTH, STICKY_NAME_WIDTH)} zIndex={4} px={3} py={2} textAlign="left" fontSize="xs" color="slate.500" borderBottom="1px solid" borderRight="1px solid" borderColor="slate.200">
                    Employee Name
                  </Box>
                  <Box as="th" px={3} py={2} textAlign="left" fontSize="xs" color="slate.500" minW="110px" borderBottom="1px solid" borderColor="slate.200">
                    Category
                  </Box>
                  {dayHeaders.map((header) => (
                    <Box
                      as="th"
                      key={header.day}
                      px={0.5}
                      py={1.5}
                      minW="36px"
                      textAlign="center"
                      borderBottom="1px solid"
                      borderColor="slate.200"
                      bg={header.isToday ? 'brand.50' : header.isSunday ? 'orange.50' : undefined}
                    >
                      <Text fontSize="xs" fontWeight="700" color={header.isToday ? 'brand.600' : 'slate.900'}>{header.day}</Text>
                      <Text fontSize="10px" color={header.isSunday ? 'orange.500' : 'slate.400'}>{header.weekday}</Text>
                    </Box>
                  ))}
                  <Box as="th" px={3} py={2} textAlign="center" fontSize="xs" color="green.700" minW="56px" borderBottom="1px solid" borderLeft="1px solid" borderColor="slate.200">
                    P
                  </Box>
                  <Box as="th" px={3} py={2} textAlign="center" fontSize="xs" color="red.600" minW="56px" borderBottom="1px solid" borderColor="slate.200">
                    A
                  </Box>
                  <Box as="th" px={3} py={2} textAlign="center" fontSize="xs" color="teal.700" minW="56px" borderBottom="1px solid" borderColor="slate.200">
                    HD
                  </Box>
                  <Box as="th" px={3} py={2} textAlign="center" fontSize="xs" color="purple.700" minW="56px" borderBottom="1px solid" borderColor="slate.200" title="Paid, casual, sick and other leave">
                    Leave
                  </Box>
                  <Box as="th" px={3} py={2} textAlign="center" fontSize="xs" color="blue.600" minW="60px" borderBottom="1px solid" borderColor="slate.200" title="Present (½ for half days) ÷ working days, excluding weekly offs and holidays">
                    %
                  </Box>
                </Box>
              </Box>
              <Box as="tbody">
                {visibleRows.map((row) => (
                  <RegisterRow
                    key={row.employeeId}
                    row={row}
                    month={month}
                    lastEditableDay={lastEditableDay}
                    isEditing={isEditing}
                    editBrush={editBrush}
                    savingDays={savingDaysByEmployee.get(row.employeeId)?.join(',') || ''}
                    isFillingRow={fillingRows.has(row.employeeId)}
                    onToggle={handleToggle}
                    onFillRow={handleFillRow}
                  />
                ))}
              </Box>
              <Box as="tfoot">
                <Box as="tr" bg="slate.50" fontWeight="700" fontSize="xs">
                  <Box
                    as="td"
                    colSpan={2}
                    {...stickyCell(0, STICKY_SERIAL_WIDTH + STICKY_NAME_WIDTH)}
                    px={3}
                    py={2}
                    color="slate.800"
                    borderTop="2px solid"
                    borderRight="1px solid"
                    borderColor="slate.200"
                  >
                    {pagination && pagination.totalPages > 1 ? 'Page total attendance' : 'Total attendance'}
                  </Box>
                  <Box
                    as="td"
                    px={3}
                    py={2}
                    color="slate.500"
                    borderTop="2px solid"
                    borderColor="slate.200"
                  >
                    {visibleRows.length} emp
                  </Box>
                  {dayHeaders.map((header, dayIndex) => {
                    const count = rowTotals.perDay[dayIndex] ?? 0;
                    const isElapsed = dayIndex < lastEditableDay;
                    return (
                      <Box
                        as="td"
                        key={header.day}
                        px={0.5}
                        py={2}
                        textAlign="center"
                        color={count > 0 ? 'green.700' : 'slate.400'}
                        borderTop="2px solid"
                        borderColor="slate.200"
                        bg={header.isToday ? 'brand.50' : header.isSunday ? 'orange.50' : undefined}
                      >
                        {isElapsed || count > 0 ? count : ''}
                      </Box>
                    );
                  })}
                  <Box as="td" px={3} py={2} textAlign="center" color="green.700" borderTop="2px solid" borderLeft="1px solid" borderColor="slate.200">
                    {rowTotals.present}
                  </Box>
                  <Box as="td" px={3} py={2} textAlign="center" color="red.600" borderTop="2px solid" borderColor="slate.200">
                    {rowTotals.absent}
                  </Box>
                  <Box as="td" px={3} py={2} textAlign="center" color="teal.700" borderTop="2px solid" borderColor="slate.200">
                    {rowTotals.halfDays}
                  </Box>
                  <Box as="td" px={3} py={2} textAlign="center" color="purple.700" borderTop="2px solid" borderColor="slate.200">
                    {rowTotals.leaves}
                  </Box>
                  <Box as="td" px={3} py={2} textAlign="center" color="blue.600" borderTop="2px solid" borderColor="slate.200">
                    {rowTotals.percentage === null ? '—' : `${rowTotals.percentage}%`}
                  </Box>
                </Box>
              </Box>
            </Box>
          </Box>
        )}

        {pagination && pagination.total > 0 && !loadError ? (
          <Flex
            direction={{ base: 'column', md: 'row' }}
            justify="space-between"
            align={{ base: 'stretch', md: 'center' }}
            gap={3}
            px={{ base: 3, md: 4 }}
            py={3}
            borderTop="1px solid"
            borderColor="slate.100"
          >
            <HStack spacing={3} fontSize="xs" color="slate.500">
              <Text>
                Showing {(pagination.page - 1) * pagination.limit + 1}–{Math.min(pagination.page * pagination.limit, pagination.total)} of {pagination.total}
              </Text>
              <Select
                aria-label="Rows per page"
                size="sm"
                w="auto"
                value={pageSize}
                onChange={(event) => setPageSize(Number(event.target.value))}
                fontSize="xs"
                borderRadius="md"
              >
                {PAGE_SIZE_OPTIONS.map((size) => <option key={size} value={size}>{size} / page</option>)}
              </Select>
            </HStack>
            <Pagination
              currentPage={pagination.page}
              totalPages={pagination.totalPages}
              onPageChange={setPage}
              isDisabled={isLoading}
            />
          </Flex>
        ) : null}
      </Box>

      {!readOnly && <AttendanceUploadDialog
        isOpen={isUploadOpen}
        date={month === today.slice(0, 7) ? today : `${month}-01`}
        organizationId={organizationId}
        locationId={locationId}
        onClose={() => setIsUploadOpen(false)}
        onSaved={(result) => {
          setMonth(result.date.slice(0, 7));
          setRefreshToken((current) => current + 1);
          const applied = (result.saved || 0) + (result.updated || 0);
          toast({
            title: applied > 0
              ? `${applied} attendance record${applied === 1 ? '' : 's'} saved`
              : 'No attendance records were saved',
            description: [
              result.updated ? `${result.updated} updated.` : '',
              result.skippedNotJoined ? `${result.skippedNotJoined} skipped (before joining date).` : '',
              result.skippedBlocked ? `${result.skippedBlocked} skipped for blocked employees.` : '',
            ].filter(Boolean).join(' ') || undefined,
            status: applied > 0 ? 'success' : 'warning',
            position: 'top',
          });
        }}
      />}
    </Stack>
  );
}

export default AttendanceRegisterGrid;
