import apiClient from './client';
import type { Pagination } from './orders';

export type Customer = {
  id: string;
  name: string;
  code: string;
  contactPerson: string | null;
  phone: string | null;
  alternatePhone: string | null;
  address: string | null;
  cityArea: string | null;
  customerType: string | null;
  // Dues carried over from before the shop was added; negative = advance.
  openingBalance: number;
  // What the shop owes now: opening + submitted orders - payments. Present
  // on server lists and details; absent on the device's offline copy.
  balance?: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
};

// A customer's account: the parts of its balance.
export type CustomerAccount = { openingBalance: number; billed: number; paid: number; balance: number };

export type StatementEntry = {
  type: 'opening' | 'order' | 'payment';
  id: string | null;
  date: string;
  at: string;
  description: string;
  reference: string | null;
  debit: number;
  credit: number;
  // A voided payment is listed but moves the balance by nothing.
  voided: boolean;
  // The balance after this entry.
  balance: number;
};

// What the form sends - every field the API accepts on create. Blank
// optional fields are sent as '' and the server stores them as null, which
// is exactly what the web form does.
export type CustomerInput = {
  name: string;
  code: string;
  contactPerson: string;
  phone: string;
  alternatePhone: string;
  address: string;
  cityArea: string;
  customerType: string;
  // Typed as text like every field; '' means none (0).
  openingBalance: string;
};

export type ListCustomersParams = {
  page?: number;
  limit?: number;
  search?: string;
  isActive?: boolean;
  cityArea?: string;
  // Only shops that owe something, biggest balance first.
  due?: boolean;
};

export function listCustomers(
  params: ListCustomersParams = {}
): Promise<{ customers: Customer[]; pagination: Pagination }> {
  const query = new URLSearchParams();
  if (params.page) query.set('page', String(params.page));
  if (params.limit) query.set('limit', String(params.limit));
  if (params.search) query.set('search', params.search);
  if (params.isActive !== undefined) query.set('isActive', String(params.isActive));
  if (params.cityArea) query.set('cityArea', params.cityArea);
  if (params.due) query.set('due', 'true');
  const suffix = query.toString();
  return apiClient.get(`/customers${suffix ? `?${suffix}` : ''}`);
}

// The city/areas the customers are in, most customers first - the area
// filter's chips.
export function listCustomerAreas(): Promise<{ areas: { area: string; customers: number }[] }> {
  return apiClient.get('/customers/areas');
}

export function getCustomer(id: string): Promise<{ customer: Customer; account: CustomerAccount }> {
  return apiClient.get(`/customers/${id}`);
}

// The shop's ledger, newest entry first, with the running balance.
export function getCustomerStatement(
  id: string,
  { page = 1, limit = 50 }: { page?: number; limit?: number } = {}
): Promise<{ account: CustomerAccount; entries: StatementEntry[]; pagination: Pagination }> {
  return apiClient.get(`/customers/${id}/statement?page=${page}&limit=${limit}`);
}

function toBody(input: Partial<CustomerInput>) {
  const { openingBalance, ...rest } = input;
  if (openingBalance === undefined) return rest;
  const value = Number(openingBalance.replace(/,/g, '').trim() || '0');
  return { ...rest, openingBalance: Number.isFinite(value) ? value : openingBalance };
}

export function createCustomer(input: CustomerInput): Promise<{ customer: Customer }> {
  return apiClient.post('/customers', toBody(input));
}

// Partial update: a field missing from the body is left untouched, so
// `{ isActive: true }` alone reactivates a customer.
export function updateCustomer(
  id: string,
  input: Partial<CustomerInput> & { isActive?: boolean }
): Promise<{ customer: Customer }> {
  return apiClient.put(`/customers/${id}`, toBody(input));
}

// Soft delete - the customer is marked inactive and can be reactivated.
export function deactivateCustomer(id: string): Promise<{ customer: Customer }> {
  return apiClient.delete(`/customers/${id}`);
}
