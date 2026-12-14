import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Linking, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { Button } from '@/components/form/Button';
import { fromIsoDate, toIsoDate } from '@/components/form/DateField';
import { PressableScale } from '@/components/PressableScale';
import { AddShopsModal } from '@/components/route/AddShopsModal';
import { SkipVisitModal } from '@/components/route/SkipVisitModal';
import { ActionSheet } from '@/components/ui/ActionSheet';
import { Chip } from '@/components/ui/Chip';
import { getTeam, type TeamMember } from '@/lib/api/team';
import {
  addToRoute,
  copyRoute,
  getRoute,
  removeVisit,
  reorderRoute,
  setVisitStatus,
  type Route,
  type Visit,
} from '@/lib/api/visits';
import { useAuth } from '@/lib/auth/AuthContext';
import { useIsOnline } from '@/lib/offline/network';
import { useRole } from '@/lib/role';
import { cardShadow, colors, formatMoney, radius, spacing } from '@/lib/theme';
import { useRevalidateOnFocus } from '@/lib/usePaginatedList';

const STATUS_LOOK: Record<Visit['status'], { icon: keyof typeof Ionicons.glyphMap; fg: string; bg: string; label: string }> = {
  planned: { icon: 'ellipse-outline', fg: colors.primary, bg: colors.primarySoft, label: 'To visit' },
  visited: { icon: 'checkmark-circle', fg: colors.success, bg: colors.successSoft, label: 'Visited' },
  skipped: { icon: 'close-circle', fg: colors.warning, bg: colors.warningSoft, label: 'Skipped' },
};

function shiftDate(iso: string, days: number) {
  const date = fromIsoDate(iso);
  date.setDate(date.getDate() + days);
  return toIsoDate(date);
}

function dayLabel(iso: string) {
  const today = toIsoDate(new Date());
  if (iso === today) return 'Today';
  if (iso === shiftDate(today, 1)) return 'Tomorrow';
  if (iso === shiftDate(today, -1)) return 'Yesterday';
  return fromIsoDate(iso).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
}

function whatsappNumber(phone: string) {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.startsWith('0')) return `92${digits.slice(1)}`;
  return digits;
}

function VisitCard({
  visit,
  index,
  editing,
  isFirst,
  isLast,
  onMove,
  onPress,
  onOrder,
  onDone,
}: {
  visit: Visit;
  index: number;
  editing: boolean;
  isFirst: boolean;
  isLast: boolean;
  onMove: (direction: -1 | 1) => void;
  onPress: () => void;
  onOrder: () => void;
  onDone: () => void;
}) {
  const look = STATUS_LOOK[visit.status];
  const finished = visit.status !== 'planned';
  return (
    <PressableScale style={[styles.card, finished && styles.cardDone]} onPress={onPress} disabled={editing}>
      <View style={styles.cardTop}>
        <View style={[styles.stop, { backgroundColor: look.bg }]}>
          {finished ? (
            <Ionicons name={look.icon} size={18} color={look.fg} />
          ) : (
            <Text style={[styles.stopText, { color: look.fg }]}>{index + 1}</Text>
          )}
        </View>
        <View style={styles.cardMain}>
          <Text style={[styles.shop, finished && { color: colors.textSecondary }]} numberOfLines={1}>
            {visit.customer.name}
          </Text>
          <Text style={styles.meta} numberOfLines={1}>
            {[visit.customer.cityArea, visit.customer.address].filter(Boolean).join(' · ') || visit.customer.code}
          </Text>
          <View style={styles.tags}>
            <Text style={[styles.tag, { color: look.fg, backgroundColor: look.bg }]}>{look.label}</Text>
            {visit.order ? (
              <Text style={[styles.tag, styles.tagOrder]}>
                {visit.order.orderNumber ?? 'Draft'} · Rs {formatMoney(visit.order.total)}
              </Text>
            ) : null}
            {visit.customer.balance > 0 ? (
              <Text style={[styles.tag, styles.tagDue]}>Due Rs {formatMoney(visit.customer.balance)}</Text>
            ) : null}
          </View>
          {visit.note ? <Text style={styles.note}>“{visit.note}”</Text> : null}
        </View>
        {editing ? (
          <View style={styles.moveButtons}>
            <PressableScale onPress={() => onMove(-1)} disabled={isFirst} style={[styles.moveButton, isFirst && { opacity: 0.3 }]} accessibilityLabel="Move up">
              <Ionicons name="chevron-up" size={18} color={colors.text} />
            </PressableScale>
            <PressableScale onPress={() => onMove(1)} disabled={isLast} style={[styles.moveButton, isLast && { opacity: 0.3 }]} accessibilityLabel="Move down">
              <Ionicons name="chevron-down" size={18} color={colors.text} />
            </PressableScale>
          </View>
        ) : null}
      </View>
      {!editing && visit.status === 'planned' ? (
        <View style={styles.cardActions}>
          {visit.customer.isActive ? (
            <Button title="Book order" icon="cart-outline" compact onPress={onOrder} style={styles.flex} />
          ) : null}
          <Button title="Visited" icon="checkmark" compact variant="secondary" onPress={onDone} style={styles.flex} />
        </View>
      ) : null}
    </PressableScale>
  );
}

// The booker's day: the shops to visit, in walking order. Each stop books
// an order (which ticks the visit off by itself), records a payment, calls
// or opens directions, or is marked visited / skipped with a reason. Shops
// are added by search or by whole area, and a past day's route can be
// repeated. The owner can switch to any team member and plan their route.
export function RouteScreen({ initialDate, initialBookerId }: { initialDate?: string; initialBookerId?: string }) {
  const { user } = useAuth();
  const { isOwner } = useRole();
  const online = useIsOnline();
  const [date, setDate] = useState(initialDate || toIsoDate(new Date()));
  const [bookerId, setBookerId] = useState<string | undefined>(initialBookerId);
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [route, setRoute] = useState<Route | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [sheetVisit, setSheetVisit] = useState<Visit | null>(null);
  const [skipVisit, setSkipVisit] = useState<Visit | null>(null);
  const [busy, setBusy] = useState(false);

  const viewingOwn = !bookerId || bookerId === user?.id;

  useEffect(() => {
    if (!isOwner) return;
    getTeam()
      .then((data) => setTeam(data.members.filter((member) => member.isActive)))
      .catch(() => {});
  }, [isOwner]);

  const load = useCallback(async () => {
    setError(null);
    try {
      setRoute(await getRoute(date, bookerId));
      setStatus('ready');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      setStatus('error');
    }
  }, [date, bookerId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStatus('loading');
    setEditing(false);
    load();
  }, [load]);

  // Back from booking an order: the visit has been ticked off server-side.
  useRevalidateOnFocus(load);

  const onRoute = useMemo(() => new Set(route?.visits.map((visit) => visit.customer.id) ?? []), [route]);

  async function run(action: () => Promise<unknown>, failure: string) {
    setBusy(true);
    try {
      await action();
      await load();
    } catch (err) {
      Alert.alert(failure, err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  async function move(index: number, direction: -1 | 1) {
    if (!route) return;
    const ids = route.visits.map((visit) => visit.id);
    const target = index + direction;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    // Moves at once on screen; the server's answer replaces it.
    const byId = new Map(route.visits.map((visit) => [visit.id, visit]));
    setRoute({ ...route, visits: ids.map((id) => byId.get(id)!) });
    try {
      setRoute(await reorderRoute(date, ids, bookerId));
    } catch (err) {
      Alert.alert('Could not reorder', err instanceof Error ? err.message : 'Something went wrong.');
      load();
    }
  }

  function copyFromLastWeek() {
    const from = shiftDate(date, -7);
    Alert.alert(
      'Repeat last week’s route?',
      `Shops visited on ${dayLabel(from)} (${fromIsoDate(from).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}) will be added to ${dayLabel(date).toLowerCase()}'s route.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Copy route',
          onPress: () =>
            run(async () => {
              const result = await copyRoute(from, date, bookerId);
              if (!result.added) Alert.alert('Nothing to copy', 'There was no route on that day, or its shops are already planned.');
            }, 'Could not copy the route'),
        },
      ]
    );
  }

  function openDirections(visit: Visit) {
    const query = [visit.customer.name, visit.customer.address, visit.customer.cityArea].filter(Boolean).join(', ');
    Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`).catch(() =>
      Alert.alert('Could not open maps')
    );
  }

  const sheetActions = (() => {
    const visit = sheetVisit;
    if (!visit) return [];
    const phone = visit.customer.phone?.trim() || visit.customer.alternatePhone?.trim();
    const actions: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; destructive?: boolean }[] = [];
    if (visit.customer.isActive && !visit.order) {
      actions.push({ icon: 'cart-outline', label: 'Book order', onPress: () => router.push(`/orders/new?customerId=${visit.customer.id}`) });
    }
    if (visit.order) {
      actions.push({ icon: 'receipt-outline', label: `Open order ${visit.order.orderNumber ?? ''}`.trim(), onPress: () => router.push(`/orders/${visit.order!.id}`) });
    }
    actions.push({ icon: 'cash-outline', label: 'Collect payment', onPress: () => router.push(`/payments/new?customerId=${visit.customer.id}`) });
    if (phone) {
      actions.push({ icon: 'call-outline', label: `Call ${phone}`, onPress: () => Linking.openURL(`tel:${phone}`).catch(() => {}) });
      actions.push({
        icon: 'logo-whatsapp',
        label: 'WhatsApp',
        onPress: () => Linking.openURL(`https://wa.me/${whatsappNumber(phone)}`).catch(() => {}),
      });
    }
    actions.push({ icon: 'navigate-outline', label: 'Directions', onPress: () => openDirections(visit) });
    actions.push({ icon: 'storefront-outline', label: 'Shop details', onPress: () => router.push(`/customers/${visit.customer.id}`) });
    if (visit.status === 'planned') {
      actions.push({
        icon: 'checkmark-circle-outline',
        label: 'Mark visited',
        onPress: () => run(() => setVisitStatus(visit.id, 'visited'), 'Could not update the visit'),
      });
      actions.push({ icon: 'close-circle-outline', label: 'Skip with reason', onPress: () => setSkipVisit(visit) });
    } else if (!visit.order) {
      actions.push({
        icon: 'arrow-undo-outline',
        label: 'Back to “to visit”',
        onPress: () => run(() => setVisitStatus(visit.id, 'planned', null), 'Could not update the visit'),
      });
    }
    actions.push({
      icon: 'trash-outline',
      label: 'Remove from route',
      destructive: true,
      onPress: () => run(() => removeVisit(visit.id), 'Could not remove the visit'),
    });
    return actions;
  })();

  const summary = route?.summary;
  const done = summary ? summary.visited + summary.skipped : 0;
  const progress = summary && summary.planned > 0 ? done / summary.planned : 0;
  const visits = route?.visits ?? [];

  return (
    <View style={styles.flex}>
      <ScrollView
        contentContainerStyle={styles.content}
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
        }>
        {isOwner && team.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.bookers} style={styles.bookersRow}>
            <Chip label="My route" icon="person-outline" active={viewingOwn} onPress={() => setBookerId(undefined)} />
            {team.map((member) => (
              <Chip key={member.id} label={member.name} active={bookerId === member.id} onPress={() => setBookerId(member.id)} />
            ))}
          </ScrollView>
        ) : null}

        <View style={styles.dateBar}>
          <PressableScale style={styles.dateArrow} onPress={() => setDate(shiftDate(date, -1))} accessibilityLabel="Previous day">
            <Ionicons name="chevron-back" size={20} color={colors.text} />
          </PressableScale>
          <PressableScale style={styles.dateCenter} onPress={() => setDate(toIsoDate(new Date()))} accessibilityLabel="Go to today">
            <Text style={styles.dateTitle}>{dayLabel(date)}</Text>
            <Text style={styles.dateSub}>{fromIsoDate(date).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}</Text>
          </PressableScale>
          <PressableScale style={styles.dateArrow} onPress={() => setDate(shiftDate(date, 1))} accessibilityLabel="Next day">
            <Ionicons name="chevron-forward" size={20} color={colors.text} />
          </PressableScale>
        </View>

        {!online ? (
          <Text style={styles.offline}>You are offline. Routes need a connection to load and update.</Text>
        ) : null}

        {status === 'loading' ? (
          <ActivityIndicator style={styles.loading} size="large" color={colors.primary} />
        ) : status === 'error' ? (
          <ErrorState message={`Could not load the route: ${error}`} onRetry={load} />
        ) : (
          <>
            {summary && summary.planned > 0 ? (
              <View style={styles.summary}>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryTitle}>
                    {done} of {summary.planned} done
                  </Text>
                  <Text style={styles.summaryMeta}>
                    {summary.orders} order{summary.orders === 1 ? '' : 's'} · {summary.skipped} skipped
                  </Text>
                </View>
                <View style={styles.track}>
                  <View style={[styles.fill, { width: `${Math.round(progress * 100)}%` }]} />
                </View>
              </View>
            ) : null}

            <View style={styles.toolbar}>
              <Button title="Add shops" icon="add-circle-outline" compact onPress={() => setAdding(true)} style={styles.flex} disabled={busy} />
              {visits.length > 1 ? (
                <Button
                  title={editing ? 'Done' : 'Reorder'}
                  icon={editing ? 'checkmark' : 'swap-vertical-outline'}
                  compact
                  variant="secondary"
                  onPress={() => setEditing((value) => !value)}
                  style={styles.flex}
                />
              ) : (
                <Button title="Copy last week" icon="copy-outline" compact variant="secondary" onPress={copyFromLastWeek} style={styles.flex} disabled={busy} />
              )}
            </View>

            {visits.length === 0 ? (
              <EmptyState
                icon="map-outline"
                title={viewingOwn ? 'No shops planned' : 'Nothing planned for this booker'}
                message="Add the shops to visit, pick a whole area at once, or repeat last week's route."
              />
            ) : (
              visits.map((visit, index) => (
                <VisitCard
                  key={visit.id}
                  visit={visit}
                  index={index}
                  editing={editing}
                  isFirst={index === 0}
                  isLast={index === visits.length - 1}
                  onMove={(direction) => move(index, direction)}
                  onPress={() => setSheetVisit(visit)}
                  onOrder={() => router.push(`/orders/new?customerId=${visit.customer.id}`)}
                  onDone={() => run(() => setVisitStatus(visit.id, 'visited'), 'Could not update the visit')}
                />
              ))
            )}

            {visits.length > 1 && !editing ? (
              <Button title="Copy last week's route" icon="copy-outline" variant="secondary" compact onPress={copyFromLastWeek} style={styles.copyBottom} />
            ) : null}
          </>
        )}
      </ScrollView>

      <AddShopsModal
        visible={adding}
        onClose={() => setAdding(false)}
        alreadyOnRoute={onRoute}
        onAdd={async (ids) => {
          try {
            setRoute(await addToRoute(date, ids, bookerId));
          } catch (err) {
            Alert.alert('Could not add shops', err instanceof Error ? err.message : 'Something went wrong.');
            throw err;
          }
        }}
      />

      <ActionSheet
        visible={sheetVisit !== null}
        title={sheetVisit?.customer.name ?? ''}
        subtitle={sheetVisit ? STATUS_LOOK[sheetVisit.status].label : undefined}
        actions={sheetActions}
        onClose={() => setSheetVisit(null)}
      />

      <SkipVisitModal
        visible={skipVisit !== null}
        shopName={skipVisit?.customer.name ?? ''}
        onClose={() => setSkipVisit(null)}
        onSkip={async (note) => {
          const visit = skipVisit;
          if (!visit) return;
          setSkipVisit(null);
          await run(() => setVisitStatus(visit.id, 'skipped', note), 'Could not skip the visit');
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.xl, paddingBottom: spacing.xxl * 2 },
  loading: { marginTop: spacing.xxl },
  bookersRow: { flexGrow: 0, marginHorizontal: -spacing.xl, marginBottom: spacing.md },
  bookers: { paddingHorizontal: spacing.xl, gap: spacing.sm },
  dateBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.xs,
    marginBottom: spacing.md,
  },
  dateArrow: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  dateCenter: { flex: 1, alignItems: 'center' },
  dateTitle: { fontSize: 16, fontWeight: '800', color: colors.text },
  dateSub: { fontSize: 12, color: colors.textMuted, marginTop: 1 },
  offline: { fontSize: 13, color: colors.warning, marginBottom: spacing.md, textAlign: 'center' },
  summary: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: spacing.lg,
    marginBottom: spacing.md,
    ...cardShadow,
  },
  summaryRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  summaryTitle: { fontSize: 16, fontWeight: '800', color: colors.text },
  summaryMeta: { fontSize: 12, color: colors.textMuted },
  track: { height: 8, borderRadius: 4, backgroundColor: colors.surfaceMuted, marginTop: spacing.md, overflow: 'hidden' },
  fill: { height: 8, borderRadius: 4, backgroundColor: colors.success },
  toolbar: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.md },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  cardDone: { backgroundColor: colors.surfaceMuted },
  cardTop: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  stop: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  stopText: { fontSize: 14, fontWeight: '800' },
  cardMain: { flex: 1, gap: 2 },
  shop: { fontSize: 15, fontWeight: '700', color: colors.text },
  meta: { fontSize: 12.5, color: colors.textMuted },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  tag: { fontSize: 10.5, fontWeight: '700', paddingHorizontal: 7, paddingVertical: 2, borderRadius: radius.sm, overflow: 'hidden' },
  tagOrder: { color: colors.primaryDark, backgroundColor: colors.primarySoft },
  tagDue: { color: colors.danger, backgroundColor: colors.dangerSoft },
  note: { fontSize: 12.5, color: colors.textSecondary, fontStyle: 'italic', marginTop: 4 },
  moveButtons: { gap: 4 },
  moveButton: {
    width: 34,
    height: 30,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardActions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md },
  copyBottom: { marginTop: spacing.md },
});
