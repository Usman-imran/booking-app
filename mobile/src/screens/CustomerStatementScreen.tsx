import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { Button } from '@/components/form/Button';
import { PressableScale } from '@/components/PressableScale';
import { PaywallModal } from '@/components/subscription/PaywallModal';
import {
  getCustomer,
  getCustomerStatement,
  type Customer,
  type CustomerAccount,
  type StatementEntry,
} from '@/lib/api/customers';
import { voidPayment } from '@/lib/api/payments';
import { useAuth } from '@/lib/auth/AuthContext';
import { usePlan } from '@/lib/plan';
import { useRole } from '@/lib/role';
import { shareCustomerStatement } from '@/lib/statementPdf';
import { cardShadow, colors, formatDate, formatMoney, radius, spacing } from '@/lib/theme';

const PAGE_SIZE = 40;

const ICONS: Record<StatementEntry['type'], keyof typeof Ionicons.glyphMap> = {
  opening: 'flag-outline',
  order: 'receipt-outline',
  payment: 'cash-outline',
};

function EntryRow({ entry, onPress }: { entry: StatementEntry; onPress?: () => void }) {
  const isCredit = entry.credit > 0;
  const amount = isCredit ? entry.credit : entry.debit;
  const content = (
    <>
      <View style={[styles.entryIcon, { backgroundColor: isCredit ? colors.successSoft : colors.primarySoft }]}>
        <Ionicons name={ICONS[entry.type]} size={16} color={isCredit ? colors.success : colors.primary} />
      </View>
      <View style={styles.entryMain}>
        <Text style={[styles.entryTitle, entry.voided && styles.voided]} numberOfLines={1}>
          {entry.description}
          {entry.reference ? ` · ${entry.reference}` : ''}
        </Text>
        <Text style={styles.entryMeta}>
          {formatDate(entry.date)}
          {entry.voided ? ' · VOIDED' : ''}
        </Text>
      </View>
      <View style={styles.entryAmounts}>
        <Text style={[styles.entryAmount, { color: isCredit ? colors.success : colors.text }, entry.voided && styles.voided]}>
          {isCredit ? '−' : '+'} {formatMoney(amount)}
        </Text>
        <Text style={styles.entryBalance}>Bal {formatMoney(entry.balance)}</Text>
      </View>
    </>
  );
  if (!onPress) return <View style={styles.entry}>{content}</View>;
  return (
    <PressableScale style={styles.entry} onPress={onPress}>
      {content}
    </PressableScale>
  );
}

// A shop's ledger: opening balance, every submitted order and every
// payment, newest first, each with the balance after it. Orders open their
// details; a payment can be voided from here (the owner any, a booker the
// ones they collected). Pro can send the whole statement as a PDF.
export function CustomerStatementScreen({ id }: { id: string }) {
  const { user } = useAuth();
  const { isPro } = usePlan();
  const { isOwner } = useRole();
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [account, setAccount] = useState<CustomerAccount | null>(null);
  const [entries, setEntries] = useState<StatementEntry[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [paywall, setPaywall] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [details, statement] = await Promise.all([getCustomer(id), getCustomerStatement(id, { page: 1, limit: PAGE_SIZE })]);
      setCustomer(details.customer);
      setAccount(statement.account);
      setEntries(statement.entries);
      setPage(1);
      setTotalPages(statement.pagination.totalPages);
      setStatus('ready');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      setStatus('error');
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  async function loadMore() {
    if (loadingMore || page >= totalPages) return;
    setLoadingMore(true);
    try {
      const next = await getCustomerStatement(id, { page: page + 1, limit: PAGE_SIZE });
      setEntries((current) => [...current, ...next.entries]);
      setPage(page + 1);
      setTotalPages(next.pagination.totalPages);
    } catch {
      // Pull to refresh tries again.
    } finally {
      setLoadingMore(false);
    }
  }

  async function share() {
    if (!isPro) {
      setPaywall(true);
      return;
    }
    if (!user || !customer) return;
    setSharing(true);
    try {
      await shareCustomerStatement(user, customer);
    } catch (err) {
      Alert.alert('Could not create the statement', err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setSharing(false);
    }
  }

  function openEntry(entry: StatementEntry) {
    if (entry.type === 'order' && entry.id) {
      router.push(`/orders/${entry.id}`);
      return;
    }
    if (entry.type === 'payment' && entry.id && !entry.voided) {
      const paymentId = entry.id;
      Alert.alert(
        'Void this payment?',
        `Rs ${formatMoney(entry.credit)} on ${formatDate(entry.date)} will stay on the statement, marked void, and stop counting towards the balance. Use this for a bounced cheque or a payment entered by mistake.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Void payment',
            style: 'destructive',
            onPress: async () => {
              try {
                await voidPayment(paymentId);
                await load();
              } catch (err) {
                Alert.alert(
                  'Could not void',
                  err instanceof Error
                    ? `${err.message}${isOwner ? '' : ' You can only void payments you collected.'}`
                    : 'Something went wrong.'
                );
              }
            },
          },
        ]
      );
    }
  }

  if (status === 'loading') {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }
  if (status === 'error' || !account || !customer) {
    return <ErrorState message={`Could not load the statement: ${error}`} onRetry={load} />;
  }

  const due = account.balance > 0;

  return (
    <View style={styles.flex}>
      <FlatList
        data={entries}
        keyExtractor={(item, index) => `${item.type}-${item.id ?? 'opening'}-${index}`}
        contentContainerStyle={styles.content}
        ListHeaderComponent={
          <View>
            <View style={styles.summary}>
              <Text style={styles.shop} numberOfLines={1}>
                {customer.name}
              </Text>
              <Text style={styles.summaryLabel}>{due ? 'Balance due' : account.balance < 0 ? 'In credit' : 'Balance'}</Text>
              <Text style={[styles.summaryValue, { color: due ? colors.danger : colors.success }]}>
                Rs {formatMoney(Math.abs(account.balance))}
              </Text>
              <Text style={styles.summaryParts}>
                Opening {formatMoney(account.openingBalance)} · Orders {formatMoney(account.billed)} · Paid{' '}
                {formatMoney(account.paid)}
              </Text>
            </View>
            <View style={styles.buttons}>
              <Button
                title="Collect payment"
                icon="cash-outline"
                compact
                onPress={() => router.push(`/payments/new?customerId=${id}`)}
                style={styles.flex}
              />
              <Button
                title={isPro ? 'Share PDF' : 'Share PDF · Pro'}
                icon="share-outline"
                variant="secondary"
                compact
                onPress={share}
                loading={sharing}
                style={styles.flex}
              />
            </View>
          </View>
        }
        renderItem={({ item }) => (
          <EntryRow
            entry={item}
            onPress={item.type === 'order' || (item.type === 'payment' && !item.voided) ? () => openEntry(item) : undefined}
          />
        )}
        ListEmptyComponent={<EmptyState icon="document-text-outline" title="No entries yet" message="Orders and payments for this shop will appear here." />}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await load();
              setRefreshing(false);
            }}
            tintColor={colors.primary}
          />
        }
        onEndReached={loadMore}
        onEndReachedThreshold={0.4}
        ListFooterComponent={loadingMore ? <ActivityIndicator style={styles.footer} color={colors.primary} /> : null}
      />
      <PaywallModal visible={paywall} reason="statement" onClose={() => setPaywall(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background },
  content: { padding: spacing.xl, paddingBottom: spacing.xxl * 2 },
  summary: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: spacing.lg,
    alignItems: 'center',
    marginBottom: spacing.md,
    ...cardShadow,
  },
  shop: { fontSize: 15, fontWeight: '700', color: colors.text },
  summaryLabel: { fontSize: 11, fontWeight: '700', color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.5, marginTop: spacing.sm },
  summaryValue: { fontSize: 28, fontWeight: '800', fontVariant: ['tabular-nums'], letterSpacing: -0.5 },
  summaryParts: { fontSize: 12, color: colors.textMuted, marginTop: 4, textAlign: 'center' },
  buttons: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.lg },
  entry: {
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
  entryIcon: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  entryMain: { flex: 1 },
  entryTitle: { fontSize: 14, fontWeight: '600', color: colors.text },
  entryMeta: { fontSize: 12, color: colors.textMuted, marginTop: 2 },
  entryAmounts: { alignItems: 'flex-end' },
  entryAmount: { fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
  entryBalance: { fontSize: 11, color: colors.textMuted, marginTop: 2, fontVariant: ['tabular-nums'] },
  voided: { textDecorationLine: 'line-through', color: colors.textMuted },
  footer: { paddingVertical: spacing.lg },
});
