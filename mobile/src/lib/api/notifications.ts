import apiClient from './client';
import type { Pagination } from './orders';

export type AppNotification = {
  id: string;
  type: 'order_submitted' | 'payment_received' | 'route_planned' | string;
  title: string;
  body: string;
  // Where tapping it goes: { orderId } / { customerId } / { date }.
  data: { orderId?: string; customerId?: string; paymentId?: string; date?: string };
  read: boolean;
  createdAt: string;
};

export function listNotifications(
  page = 1
): Promise<{ notifications: AppNotification[]; unread: number; pagination: Pagination }> {
  return apiClient.get(`/notifications?page=${page}&limit=30`);
}

export function getUnreadCount(): Promise<{ unread: number }> {
  return apiClient.get('/notifications/unread-count');
}

export function markNotificationsRead(input: { ids: string[] } | { all: true }) {
  return apiClient.post('/notifications/read', input);
}

export function registerPushToken(token: string, platform: string) {
  return apiClient.post('/notifications/devices', { token, platform });
}

export function unregisterPushToken(token: string) {
  return apiClient.post('/notifications/devices/remove', { token });
}
