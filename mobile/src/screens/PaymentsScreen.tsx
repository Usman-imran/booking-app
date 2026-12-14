import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { toIsoDate } from '@/components/form/DateField';
import { PressableScale } from '@/components/PressableScale';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { listPayments, paymentMethodLabel, type Payment } from '@/lib/api/payments';
import { useRole } from '@/lib/role';
import { cardShadow, colors, formatDate, formatMoney, radius, spacing } from '@/lib/theme';
import { usePaginatedList, useRevalidateOnFocus } from '@/lib/usePaginatedList';

type Period = 'today' | 'month' | 'all';

function periodRange(period: Period) {
  const now = new Date();
  if (period === 'today') return { dateFrom: toIsoDate(now), dateTo: toIsoDate(now) };
  if (period === 'month') return { dateFrom: toIsoDate(new Date(now.getFullYear(), now.getMonth(), 1)), dateTo: toIsoDate(now) };
  return {};
}

function PaymentRow({ payment, showCollector }: { payment: Payment; showCollector: boolean }) {
  return (
    <PressableScale style={styles.row} onPress={() => router.push(`/customers/${payment.customerId}/statement`)}>
      <View style={styles.icon}>
        <Ionicons name="cash-outline" size={18} color={colors.success} />
      </View>
      <View style={styles.main}>
        <Text style={styles.shop} numberOfLines={1}>
          {payment.customer.name}
        </Text>
        <Text style={styles.meta} numberOfLines={1}>
          {formatDate(payment.paidOn)} · {paymentMethodLabel(payment.method)}
          {payment.reference ? ` · ${payment.reference}` : ''}
          {showCollector ? ` · ${payment.receivedBy.name}` : ''}
        </Text>
      </View>
      <Text style={styles.amount}>Rs {formatMoney(payment.amount)}</Text>
    </PressableScale>
  );
}

// Money collected from shops. The owner sees every payment their team
// took; a booker sees what they collected themselves. Tapping one opens
// that shop's statement, where it can be voided.
export function PaymentsScreen() {
  const { isOwner } = useRole();
  const [period, setPeriod] = useState<Period>('today');
  const [total, setTotal] = useState<number | null>(null);

  const fetchPage = useCallback(
    async (page: number) => {
      const result = await listPayments({ page, limit: 30, ...periodRange(period) });
      setTotal(result.totalAmount);
      return { items: result.payments, pagination: result.pagination };
    },
    [period]
  );

  const list = usePaginatedList(fetchPage);
  useRevalidateOnFocus(list.revalidate);

  return (
    <View style={styles.flex}>
      <View style={styles.top}>
        <SegmentedControl
          segments={[
            { key: 'today', label: 'Today' },
            { key: 'month', label: 'This month' },
            { key: 'all', label: 'All' },
          ]}
          value={period}
          onChange={setPeriod}
        />
        <View style={styles.totalCard}>
          <Text style={styles.totalLabel}>{isOwner ? 'Collected' : 'You collected'}</Text>
          <Text style={styles.totalValue}>Rs {formatMoney(total ?? 0)}</Text>
          <Text style={styles.totalMeta}>
            {list.pagination ? `${list.pagination.total} payment${list.pagination.total === 1 ? '' : 's'}` : ' '}
          </Text>
        </View>
      </View>

      {list.status === 'loading' ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : list.status === 'error' ? (
        <ErrorState message={`Could not load payments: ${list.error}`} onRetry={list.retry} />
      ) : (
        <FlatList
          data={list.items}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          renderItem={({ item }) => <PaymentRow payment={item} showCollector={isOwner} />}
          refreshControl={<RefreshControl refreshing={list.isRefreshing} onRefresh={list.refresh} tintColor={colors.primary} />}
          onEndReached={list.loadMore}
          onEndReachedThreshold={0.4}
          ListEmptyComponent={
            <EmptyState icon="cash-outline" title="No payments" message="Collect one from a shop's page or a stop on your route." />
          }
          ListFooterComponent={list.isLoadingMore ? <ActivityIndicator style={styles.footer} color={colors.primary} /> : null}
        />
      )}

      <PressableScale style={styles.fab} onPress={() => router.push('/payments/new')} accessibilityLabel="Collect payment">
        <Ionicons name="add" size={20} color="#fff" />
        <Text style={styles.fabText}>Collect payment</Text>
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  top: { paddingTop: spacing.md, gap: spacing.md },
  totalCard: {
    marginHorizontal: spacing.xl,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: spacing.lg,
    ...cardShadow,
  },
  totalLabel: { fontSize: 11, fontWeight: '700', color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.5 },
  totalValue: { fontSize: 26, fontWeight: '800', color: colors.success, fontVariant: ['tabular-nums'], marginTop: 2 },
  totalMeta: { fontSize: 12, color: colors.textMuted, marginTop: 2 },
  listContent: { padding: spacing.xl, paddingBottom: 96, flexGrow: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  icon: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.successSoft, alignItems: 'center', justifyContent: 'center' },
  main: { flex: 1 },
  shop: { fontSize: 14.5, fontWeight: '700', color: colors.text },
  meta: { fontSize: 12, color: colors.textMuted, marginTop: 2 },
  amount: { fontSize: 14.5, fontWeight: '800', color: colors.success, fontVariant: ['tabular-nums'] },
  footer: { paddingVertical: spacing.lg },
  fab: {
    position: 'absolute',
    right: spacing.xl,
    bottom: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.success,
    borderRadius: radius.full,
    paddingHorizontal: spacing.lg + 2,
    height: 50,
    elevation: 6,
  },
  fabText: { color: '#fff', fontSize: 14.5, fontWeight: '700' },
});
