import apiClient from './client';

export type VisitStatus = 'planned' | 'visited' | 'skipped';

export type Visit = {
  id: string;
  bookerId: string;
  date: string;
  position: number;
  status: VisitStatus;
  note: string | null;
  completedAt: string | null;
  customer: {
    id: string;
    name: string;
    code: string;
    phone: string | null;
    alternatePhone: string | null;
    address: string | null;
    cityArea: string | null;
    contactPerson: string | null;
    isActive: boolean;
    balance: number;
  };
  // The order booked on this visit, if any.
  order: { id: string; orderNumber: string | null; total: number; status: string } | null;
};

export type Route = {
  date: string;
  bookerId: string;
  summary: { planned: number; visited: number; skipped: number; orders: number };
  visits: Visit[];
  // How many shops a plan/copy call actually added (duplicates are skipped).
  added?: number;
};

// `bookerId` is for the owner planning a team member's route; omitted, it
// is the signed-in booker's own.
export function getRoute(date: string, bookerId?: string): Promise<Route> {
  const query = new URLSearchParams({ date });
  if (bookerId) query.set('bookerId', bookerId);
  return apiClient.get(`/visits?${query.toString()}`);
}

export function addToRoute(date: string, customerIds: string[], bookerId?: string): Promise<Route> {
  return apiClient.post('/visits', { date, customerIds, bookerId });
}

export function copyRoute(fromDate: string, toDate: string, bookerId?: string): Promise<Route> {
  return apiClient.post('/visits/copy', { fromDate, toDate, bookerId });
}

export function reorderRoute(date: string, ids: string[], bookerId?: string): Promise<Route> {
  return apiClient.put('/visits/order', { date, ids, bookerId });
}

export function setVisitStatus(id: string, status: VisitStatus, note?: string | null): Promise<{ visit: Visit }> {
  return apiClient.put(`/visits/${id}`, note === undefined ? { status } : { status, note });
}

export function removeVisit(id: string): Promise<{ deleted: boolean }> {
  return apiClient.delete(`/visits/${id}`);
}

export type TeamRouteSummary = {
  bookerId: string;
  bookerName: string;
  planned: number;
  visited: number;
  skipped: number;
  orders: number;
};

// The owner's view: how every booker's route went that day.
export function getTeamRoutes(date: string): Promise<{ date: string; bookers: TeamRouteSummary[] }> {
  return apiClient.get(`/visits/team?date=${date}`);
}
