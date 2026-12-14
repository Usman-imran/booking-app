import apiClient from './client';

export type DashboardData = {
  date: string;
  year: number;
  month: number;
  today: { orders: number; sales: number };
  monthly: { orders: number; sales: number };
  target: {
    id: number | null;
    targetAmount: number;
    achieved: number;
    remaining: number;
    achievementPercent: number;
    status: 'achieved' | 'in-progress' | 'not-started' | 'no-target';
  };
  draftOrders: number;
  recentOrders: {
    id: number;
    orderNumber: string;
    submittedAt: string | null;
    status: string;
    total: number;
    customer: { name: string; code: string };
  }[];
  // What every shop owes together, and how many owe anything.
  receivables: { outstanding: number; customersDue: number };
  // Money collected (by this booker, for a team member).
  collections: { today: { amount: number; payments: number }; month: { amount: number; payments: number } };
  // Today's route at a glance.
  route: { date: string; planned: number; visited: number; skipped: number };
  role: 'owner' | 'member';
};

export function getDashboard(): Promise<DashboardData> {
  return apiClient.get('/dashboard');
}
