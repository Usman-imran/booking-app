import apiClient from './client';
import type { CustomerAccount } from './customers';
import type { Pagination } from './orders';

export type PaymentMethod = 'cash' | 'bank' | 'cheque' | 'online' | 'other';

export const PAYMENT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'bank', label: 'Bank transfer' },
  { value: 'online', label: 'Online / wallet' },
  { value: 'other', label: 'Other' },
];

export function paymentMethodLabel(method: PaymentMethod) {
  return PAYMENT_METHODS.find((item) => item.value === method)?.label ?? method;
}

export type Payment = {
  id: string;
  customerId: string;
  customer: { id: string; name: string; code: string };
  receivedBy: { id: string; name: string };
  amount: number;
  method: PaymentMethod;
  reference: string | null;
  notes: string | null;
  paidOn: string;
  voided: boolean;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
  createdAt: string;
};

export type PaymentInput = {
  customerId: string;
  amount: number;
  method: PaymentMethod;
  reference?: string;
  notes?: string;
  paidOn?: string;
  // Idempotency key: a retried save never records the same money twice.
  clientRef: string;
};

// Records money received from a shop. Returns the shop's account after it.
export function recordPayment(input: PaymentInput): Promise<{ payment: Payment; account: CustomerAccount }> {
  return apiClient.post('/payments', input);
}

export type ListPaymentsParams = {
  page?: number;
  limit?: number;
  customerId?: string;
  dateFrom?: string;
  dateTo?: string;
  includeVoided?: boolean;
};

export function listPayments(
  params: ListPaymentsParams = {}
): Promise<{ payments: Payment[]; totalAmount: number; pagination: Pagination }> {
  const query = new URLSearchParams();
  if (params.page) query.set('page', String(params.page));
  if (params.limit) query.set('limit', String(params.limit));
  if (params.customerId) query.set('customerId', params.customerId);
  if (params.dateFrom) query.set('dateFrom', params.dateFrom);
  if (params.dateTo) query.set('dateTo', params.dateTo);
  if (params.includeVoided) query.set('includeVoided', 'true');
  const suffix = query.toString();
  return apiClient.get(`/payments${suffix ? `?${suffix}` : ''}`);
}

// Takes a payment out of the balance; it stays on the statement, marked void.
export function voidPayment(id: string, reason?: string): Promise<{ payment: Payment; account: CustomerAccount }> {
  return apiClient.post(`/payments/${id}/void`, { reason: reason || undefined });
}
