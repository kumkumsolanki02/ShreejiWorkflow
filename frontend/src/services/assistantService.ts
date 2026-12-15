import api from './api';

export type AssistantDocumentType =
  | 'salary_slip'
  | 'payroll'
  | 'wage_register'
  | 'attendance_register'
  | 'bank_invoice'
  | 'payroll_run'
  | 'client_invoice'
  | 'get_all_documents'
  | 'statutory_document';
export type AssistantFormat = 'pdf' | 'excel';

export type AssistantPackDocumentKey =
  | 'cover_letter'
  | 'attendance'
  | 'invoice'
  | 'bank_invoice'
  | 'wage_register'
  | 'bank_statement'
  | 'epf_ecr'
  | 'esic'
  | 'payment_confirmation_receipt'
  | 'pf_provisional_challan'
  | 'esic_transaction_details'
  | 'esic_transaction_details_2';

export type AssistantStatutoryDocType =
  | 'bank_statement'
  | 'epf_ecr'
  | 'esic'
  | 'payment_confirmation_receipt'
  | 'pf_provisional_challan'
  | 'esic_transaction_details'
  | 'esic_transaction_details_2';

export type AssistantDocument = {
  type: AssistantDocumentType;
  format: AssistantFormat;
  month: string;
  organizationId: string | null;
  locationId: string | null;
  /** When set (org “all locations”), download loops one file per location for registers/bank. */
  locationIds?: string[] | null;
  locationScope?: 'single' | 'all_in_org' | null;
  employeeIds: string[] | null;
  batchId?: string | null;
  reprint?: boolean;
  title: string;
  /** Get All Documents pack keys (same as location Get All Docs page). */
  packDocuments?: AssistantPackDocumentKey[] | null;
  months?: string[] | null;
  locationName?: string | null;
  locationOpNumber?: string | null;
  locationAddress?: string | null;
  docType?: AssistantStatutoryDocType | null;
};

export type AssistantPlan = {
  type: AssistantDocumentType | 'mark_attendance' | 'edit_attendance' | 'salary_amount' | 'employee_attendance' | 'cancel' | string;
  format?: AssistantFormat;
  month?: string;
  organizationId?: string | null;
  locationId?: string | null;
  locationIds?: string[];
  batchId?: string | null;
  employeeId?: string | null;
  status?: string | null;
  restStatus?: string | null;
  dates?: string[];
  count?: number | null;
  confirm?: boolean;
  latest?: boolean;
  full?: boolean;
  pendingActionId?: string;
};

export type AssistantChoice = { label: string; plan: AssistantPlan };

export type AssistantExecution = {
  status?: string;
  verified?: boolean;
};

export type AssistantPendingAction = {
  id: string;
  toolName?: string;
  summary?: string;
  expiresAt?: string;
  status?: string;
};

export type AssistantResponse = {
  success?: boolean;
  reply: string;
  source: 'ai' | 'rules' | 'plan' | 'data' | 'tool' | 'validation' | 'pending_action';
  document?: AssistantDocument;
  choices?: AssistantChoice[];
  sessionId: string;
  intent?: string;
  pendingAction?: AssistantPendingAction | null;
  execution?: AssistantExecution;
  data?: unknown;
  error?: { code?: string; message?: string; retryable?: boolean };
};

export type AssistantSessionMessage = { role: 'user' | 'assistant'; content: string; document?: AssistantDocument };

export type AssistantFeedbackType =
  | 'correct_answer'
  | 'incorrect_answer'
  | 'wrong_intent'
  | 'missing_details'
  | 'wrong_calculation'
  | 'failed_action'
  | 'irrelevant_response'
  | 'language_issue';

export type AssistantFeedbackSummary = {
  total: number;
  pending: number;
  approved: number;
  rejected: number;
  repeatedErrors: Array<{ type: string; count: number }>;
};

export async function askAssistant(
  input: {
    message?: string;
    plan?: AssistantPlan;
    label?: string;
    sessionId?: string | null;
    language?: string;
    confirmPendingActionId?: string;
    cancel?: boolean;
  },
  signal?: AbortSignal,
): Promise<AssistantResponse> {
  const { data } = await api.post<AssistantResponse>('/assistant/ask', input, { signal });
  return data;
}

export async function getAssistantSession(sessionId: string) {
  const { data } = await api.get<{
    sessionId: string;
    messages: AssistantSessionMessage[];
    pendingAction?: AssistantPendingAction | null;
  }>(
    `/assistant/sessions/${encodeURIComponent(sessionId)}`,
  );
  return data;
}

export async function deleteAssistantSession(sessionId: string) {
  await api.delete(`/assistant/sessions/${encodeURIComponent(sessionId)}`);
}

export async function submitAssistantFeedback(input: {
  type: AssistantFeedbackType;
  sessionId?: string | null;
  originalRequest?: string;
  assistantResponse?: string;
  detectedIntent?: string;
  toolName?: string;
  correction?: string;
  expectedBehaviour?: string;
}) {
  const { data } = await api.post<{
    success: boolean;
    feedback: { id: string; type: string; status: string };
  }>('/assistant/feedback', input);
  return data;
}

export async function listAssistantFeedback(status?: string) {
  const { data } = await api.get<{
    success: boolean;
    summary: AssistantFeedbackSummary;
    items: Array<{
      id: string;
      type: string;
      status: string;
      originalRequest: string;
      assistantResponse: string;
      correction: string;
      expectedBehaviour: string;
      createdAt: string;
    }>;
  }>('/assistant/feedback', { params: status ? { status } : undefined });
  return data;
}

export async function reviewAssistantFeedback(
  id: string,
  body: { status: 'approved' | 'rejected'; reviewNote?: string },
) {
  const { data } = await api.patch<{ success: boolean }>(`/assistant/feedback/${encodeURIComponent(id)}`, body);
  return data;
}
