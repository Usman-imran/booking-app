import { Ionicons } from '@expo/vector-icons';
import { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { PressableScale } from '@/components/PressableScale';
import { listNotifications, markNotificationsRead, type AppNotification } from '@/lib/api/notifications';
import { openNotificationTarget, refreshUnreadCount } from '@/lib/notifications';
import { colors, formatDateTime, radius, spacing } from '@/lib/theme';
import { usePaginatedList, useRevalidateOnFocus } from '@/lib/usePaginatedList';

const ICONS: Record<string, { icon: keyof typeof Ionicons.glyphMap; fg: string; bg: string }> = {
  order_submitted: { icon: 'receipt', fg: colors.primary, bg: colors.primarySoft },
  payment_received: { icon: 'cash', fg: colors.success, bg: colors.successSoft },
  route_planned: { icon: 'map', fg: colors.accent.purple.fg, bg: colors.accent.purple.bg },
};

// What the team has been doing: orders booked, payments collected, routes
// planned. Tapping one marks it read and opens what it is about.
export function NotificationsScreen() {
  const [unread, setUnread] = useState(0);
  const fetchPage = useCallback(async (page: number) => {
    const result = await listNotifications(page);
    setUnread(result.unread);
    return { items: result.notifications, pagination: result.pagination };
  }, []);
  const list = usePaginatedList(fetchPage);
  useRevalidateOnFocus(list.revalidate);

  async function open(notification: AppNotification) {
    if (!notification.read) {
      markNotificationsRead({ ids: [notification.id] })
        .then(refreshUnreadCount)
        .catch(() => {});
    }
    openNotificationTarget(notification.data);
  }

  async function markAll() {
    await markNotificationsRead({ all: true }).catch(() => {});
    refreshUnreadCount();
    list.refresh();
  }

  return (
    <View style={styles.flex}>
      {unread > 0 ? (
        <Pressable style={styles.markAll} onPress={markAll} hitSlop={8}>
          <Text style={styles.markAllText}>Mark all {unread} as read</Text>
        </Pressable>
      ) : null}
      {list.status === 'loading' ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : list.status === 'error' ? (
        <ErrorState message={`Could not load notifications: ${list.error}`} onRetry={list.retry} />
      ) : (
        <FlatList
          data={list.items}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.content}
          refreshControl={<RefreshControl refreshing={list.isRefreshing} onRefresh={list.refresh} tintColor={colors.primary} />}
          onEndReached={list.loadMore}
          onEndReachedThreshold={0.4}
          ListEmptyComponent={
            <EmptyState
              icon="notifications-outline"
              title="Nothing yet"
              message="You'll hear here when your team books an order, collects a payment, or when your route is planned."
            />
          }
          renderItem={({ item }) => {
            const look = ICONS[item.type] ?? { icon: 'notifications' as const, fg: colors.primary, bg: colors.primarySoft };
            return (
              <PressableScale style={[styles.row, !item.read && styles.rowUnread]} onPress={() => open(item)}>
                <View style={[styles.icon, { backgroundColor: look.bg }]}>
                  <Ionicons name={look.icon} size={18} color={look.fg} />
                </View>
                <View style={styles.main}>
                  <Text style={[styles.title, !item.read && styles.titleUnread]} numberOfLines={2}>
                    {item.title}
                  </Text>
                  <Text style={styles.body} numberOfLines={2}>
                    {item.body}
                  </Text>
                  <Text style={styles.time}>{formatDateTime(item.createdAt)}</Text>
                </View>
                {!item.read ? <View style={styles.dot} /> : null}
              </PressableScale>
            );
          }}
          ListFooterComponent={list.isLoadingMore ? <ActivityIndicator style={styles.footer} color={colors.primary} /> : null}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  content: { padding: spacing.xl, flexGrow: 1 },
  markAll: { alignSelf: 'flex-end', paddingHorizontal: spacing.xl, paddingTop: spacing.md },
  markAllText: { fontSize: 13.5, fontWeight: '700', color: colors.primary },
  row: {
    flexDirection: 'row',
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  rowUnread: { borderColor: colors.primarySoft, backgroundColor: '#f8fbff' },
  icon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  main: { flex: 1, gap: 2 },
  title: { fontSize: 14, fontWeight: '600', color: colors.textSecondary },
  titleUnread: { fontWeight: '800', color: colors.text },
  body: { fontSize: 13, color: colors.textSecondary },
  time: { fontSize: 11.5, color: colors.textMuted, marginTop: 2 },
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.primary, marginTop: 4 },
  footer: { paddingVertical: spacing.lg },
});
