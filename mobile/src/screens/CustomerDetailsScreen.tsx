import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { DetailCard } from '@/components/DetailCard';
import { ErrorState } from '@/components/ErrorState';
import { Banner } from '@/components/form/Banner';
import { Button } from '@/components/form/Button';
import { PressableScale } from '@/components/PressableScale';
import { toIsoDate } from '@/components/form/DateField';
import {
  deactivateCustomer,
  getCustomer,
  updateCustomer,
  type Customer,
  type CustomerAccount,
} from '@/lib/api/customers';
import { listPayments, paymentMethodLabel, type Payment } from '@/lib/api/payments';
import { addToRoute } from '@/lib/api/visits';
import { cardShadow, colors, formatDate, formatMoney, radius, spacing } from '@/lib/theme';

type IconName = keyof typeof Ionicons.glyphMap;

function Action({ icon, label, onPress, tone = colors.primary }: { icon: IconName; label: string; onPress: () => void; tone?: string }) {
  return (
    <PressableScale style={styles.action} onPress={onPress} accessibilityLabel={label}>
      <View style={[styles.actionIcon, { backgroundColor: `${tone}1A` }]}>
        <Ionicons name={icon} size={19} color={tone} />
      </View>
      <Text style={styles.actionLabel} numberOfLines={1}>
        {label}
      </Text>
    </PressableScale>
  );
}

// The shop's account: what it owes now, and how that is made up.
function AccountCard({ account, onStatement }: { account: CustomerAccount; onStatement: () => void }) {
  const due = account.balance > 0;
  const credit = account.balance < 0;
  return (
    <View style={styles.account}>
      <View style={styles.accountTop}>
        <View>
          <Text style={styles.accountLabel}>{due ? 'Balance due' : credit ? 'Advance (in credit)' : 'Balance'}</Text>
          <Text style={[styles.accountValue, due ? { color: colors.danger } : { color: colors.success }]}>
            Rs {formatMoney(Math.abs(account.balance))}
          </Text>
        </View>
        <PressableScale style={styles.statementLink} onPress={onStatement} accessibilityLabel="Open statement">
          <Text style={styles.statementText}>Statement</Text>
          <Ionicons name="chevron-forward" size={15} color={colors.primary} />
        </PressableScale>
      </View>
      <View style={styles.accountParts}>
        <View style={styles.accountPart}>
          <Text style={styles.partLabel}>Opening</Text>
          <Text style={styles.partValue}>{formatMoney(account.openingBalance)}</Text>
        </View>
        <View style={styles.accountPart}>
          <Text style={styles.partLabel}>Orders</Text>
          <Text style={styles.partValue}>{formatMoney(account.billed)}</Text>
        </View>
        <View style={styles.accountPart}>
          <Text style={styles.partLabel}>Paid</Text>
          <Text style={styles.partValue}>{formatMoney(account.paid)}</Text>
        </View>
      </View>
    </View>
  );
}

// Mirrors the web's CustomerDetails: every field, Edit, and the
// deactivate / reactivate toggle. Reloads whenever the screen regains focus
// so changes made on the Edit screen show as soon as it is dismissed.
export function CustomerDetailsScreen({ id }: { id: string }) {
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [account, setAccount] = useState<CustomerAccount | null>(null);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [data, recent] = await Promise.all([
        getCustomer(id),
        listPayments({ customerId: id, limit: 3 }).catch(() => null),
      ]);
      setCustomer(data.customer);
      setAccount(data.account);
      setPayments(recent?.payments ?? []);
      setStatus('ready');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      setStatus('error');
    }
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  async function refresh() {
    setIsRefreshing(true);
    await load();
    setIsRefreshing(false);
  }

  async function toggleActive() {
    if (!customer) return;
    setIsMutating(true);
    setActionError(null);
    try {
      if (customer.isActive) {
        await deactivateCustomer(id);
      } else {
        await updateCustomer(id, { isActive: true });
      }
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setIsMutating(false);
    }
  }

  async function addToTodaysRoute() {
    try {
      const route = await addToRoute(toIsoDate(new Date()), [id]);
      Alert.alert(
        route.added ? 'Added to your route' : 'Already on your route',
        `${customer?.name} is stop ${route.visits.findIndex((visit) => visit.customer.id === id) + 1} of ${route.visits.length} today.`,
        [
          { text: 'OK' },
          { text: 'Open route', onPress: () => router.push('/route') },
        ]
      );
    } catch (err) {
      Alert.alert('Could not add to route', err instanceof Error ? err.message : 'Something went wrong.');
    }
  }

  function confirmToggle() {
    if (!customer) return;
    Alert.alert(
      customer.isActive ? 'Deactivate customer?' : 'Reactivate customer?',
      customer.isActive
        ? `${customer.name} will be marked inactive and won't be selectable for new orders. You can reactivate it later.`
        : `${customer.name} will be marked active again.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: customer.isActive ? 'Deactivate' : 'Reactivate',
          style: customer.isActive ? 'destructive' : 'default',
          onPress: toggleActive,
        },
      ]
    );
  }

  if (status === 'loading') {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  if (status === 'error' || !customer) {
    return <ErrorState message={`Could not load customer: ${error}`} onRetry={load} />;
  }

  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={refresh} tintColor={colors.primary} />}>
      <View style={styles.hero}>
        <Avatar name={customer.name} size={72} />
        <Text style={styles.name}>{customer.name}</Text>
        <Text style={styles.code}>{customer.code}</Text>
        <Text style={[styles.statusPill, customer.isActive ? styles.statusActive : styles.statusInactive]}>
          {customer.isActive ? 'Active' : 'Inactive'}
        </Text>
      </View>

      {actionError ? <Banner kind="error">{actionError}</Banner> : null}

      {account ? <AccountCard account={account} onStatement={() => router.push(`/customers/${id}/statement`)} /> : null}

      <View style={styles.actionsRow}>
        {customer.isActive ? (
          <Action icon="cart-outline" label="Book order" onPress={() => router.push(`/orders/new?customerId=${id}`)} />
        ) : null}
        <Action
          icon="cash-outline"
          label="Collect"
          tone={colors.success}
          onPress={() => router.push(`/payments/new?customerId=${id}`)}
        />
        {customer.isActive ? (
          <Action icon="map-outline" label="Add to route" tone={colors.accent.purple.fg} onPress={addToTodaysRoute} />
        ) : null}
        <Action
          icon="document-text-outline"
          label="Statement"
          tone={colors.accent.orange.fg}
          onPress={() => router.push(`/customers/${id}/statement`)}
        />
      </View>

      {payments.length > 0 ? (
        <DetailCard
          title="Recent payments"
          items={payments.map((payment) => ({
            label: `${formatDate(payment.paidOn)} · ${paymentMethodLabel(payment.method)}`,
            value: `Rs ${formatMoney(payment.amount)}`,
            highlight: true,
          }))}
        />
      ) : null}

      <DetailCard
        title="Contact"
        items={[
          { label: 'Contact Person', value: customer.contactPerson },
          { label: 'Phone', value: customer.phone },
          { label: 'Alternate Phone', value: customer.alternatePhone },
          { label: 'City / Area', value: customer.cityArea },
          { label: 'Address', value: customer.address },
        ]}
      />
      <DetailCard
        title="Details"
        items={[
          { label: 'Customer Type', value: customer.customerType },
          { label: 'Added', value: formatDate(customer.createdAt) },
          { label: 'Last updated', value: formatDate(customer.updatedAt) },
        ]}
      />

      <View style={styles.actions}>
        <Button
          title="Edit Customer"
          icon="create-outline"
          onPress={() => router.push(`/customers/${id}/edit`)}
          disabled={isMutating}
        />
        <Button
          title={customer.isActive ? 'Deactivate' : 'Reactivate'}
          icon={customer.isActive ? 'person-remove-outline' : 'person-add-outline'}
          variant={customer.isActive ? 'danger' : 'secondary'}
          onPress={confirmToggle}
          loading={isMutating}
        />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, paddingBottom: spacing.xxl * 2 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background },
  hero: { alignItems: 'center', gap: 4, paddingBottom: spacing.xl },
  name: { fontSize: 22, fontWeight: '700', color: colors.text, marginTop: spacing.sm, textAlign: 'center' },
  code: { fontSize: 14, color: colors.textMuted },
  statusPill: {
    marginTop: spacing.sm,
    fontSize: 11,
    fontWeight: '700',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    overflow: 'hidden',
    textTransform: 'uppercase',
  },
  statusActive: { color: colors.success, backgroundColor: colors.successSoft },
  statusInactive: { color: colors.danger, backgroundColor: colors.dangerSoft },
  actions: { gap: spacing.md, marginTop: spacing.sm },

  account: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: spacing.lg,
    marginBottom: spacing.lg,
    ...cardShadow,
  },
  accountTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  accountLabel: { fontSize: 12, fontWeight: '700', color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.5 },
  accountValue: { fontSize: 26, fontWeight: '800', marginTop: 2, fontVariant: ['tabular-nums'], letterSpacing: -0.5 },
  statementLink: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingVertical: 4 },
  statementText: { fontSize: 14, fontWeight: '700', color: colors.primary },
  accountParts: {
    flexDirection: 'row',
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  accountPart: { flex: 1 },
  partLabel: { fontSize: 11, color: colors.textMuted, fontWeight: '600' },
  partValue: { fontSize: 14, fontWeight: '700', color: colors.text, marginTop: 2, fontVariant: ['tabular-nums'] },

  actionsRow: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.lg },
  action: {
    flex: 1,
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    paddingVertical: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  actionIcon: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  actionLabel: { fontSize: 12, fontWeight: '700', color: colors.text },
});
