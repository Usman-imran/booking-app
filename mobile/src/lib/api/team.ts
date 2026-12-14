import apiClient from './client';

export type TeamMember = {
  id: string;
  name: string;
  username: string;
  phone: string | null;
  isActive: boolean;
  createdAt: string;
  // This month's submitted orders and sales.
  monthOrders: number;
  monthSales: number;
  lastOrderAt: string | null;
};

export function getTeam(): Promise<{ members: TeamMember[]; limit: number; canAdd: boolean }> {
  return apiClient.get('/team');
}

// Pro only: a Free account gets a 402.
export function addTeamMember(input: { name: string; username: string; password: string; phone?: string }) {
  return apiClient.post('/team', input);
}

export function updateTeamMember(
  id: string,
  input: { name?: string; phone?: string | null; password?: string; isActive?: boolean }
): Promise<{ member: TeamMember }> {
  return apiClient.put(`/team/${id}`, input);
}
