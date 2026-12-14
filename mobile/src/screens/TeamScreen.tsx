import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { Banner } from '@/components/form/Banner';
import { Button } from '@/components/form/Button';
import { Field } from '@/components/form/Field';
import { PressableScale } from '@/components/PressableScale';
import { PaywallModal } from '@/components/subscription/PaywallModal';
import { ActionSheet } from '@/components/ui/ActionSheet';
import { ApiRequestError } from '@/lib/api/client';
import { addTeamMember, getTeam, updateTeamMember, type TeamMember } from '@/lib/api/team';
import { TEAM_LIMIT, usePlan } from '@/lib/plan';
import { cardShadow, colors, formatCompactMoney, formatDate, initialsOf, radius, spacing } from '@/lib/theme';

type FormMode = { kind: 'add' } | { kind: 'password'; member: TeamMember };

// Add a booker, or set a new password for one. The owner tells the booker
// their username and password themselves - there is no email in this app.
function MemberForm({ mode, onClose, onSaved }: { mode: FormMode; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const adding = mode.kind === 'add';

  async function save() {
    setError(null);
    if (adding && (!name.trim() || !username.trim())) {
      setError('Enter the booker’s name and a username.');
      return;
    }
    if (password.length < 8) {
      setError('The password must be at least 8 characters.');
      return;
    }
    setSaving(true);
    try {
      if (adding) {
        await addTeamMember({ name: name.trim(), username: username.trim(), password, phone: phone.trim() || undefined });
        Alert.alert(
          'Booker added',
          `${name.trim()} can now sign in on their phone with:\n\nUsername: ${username.trim()}\nPassword: ${password}\n\nThey will book into your business and see your customers and products.`
        );
      } else {
        await updateTeamMember(mode.member.id, { password });
        Alert.alert('Password changed', `Tell ${mode.member.name} their new password: ${password}`);
      }
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
        <View style={styles.sheet}>
          <Text style={styles.sheetTitle}>{adding ? 'Add a booker' : `New password for ${mode.member.name}`}</Text>
          {error ? <Banner kind="error">{error}</Banner> : null}
          {adding ? (
            <>
              <Field label="Full name" required value={name} onChangeText={setName} autoCapitalize="words" maxLength={150} />
              <Field
                label="Username"
                required
                value={username}
                onChangeText={(text) => setUsername(text.replace(/\s/g, ''))}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={50}
                hint="What they type to sign in."
              />
              <Field label="Phone" value={phone} onChangeText={setPhone} keyboardType="phone-pad" maxLength={20} />
            </>
          ) : null}
          <Field
            label="Password"
            required
            value={password}
            onChangeText={setPassword}
            autoCapitalize="none"
            autoCorrect={false}
            hint="At least 8 characters. You'll give it to them."
          />
          <View style={styles.sheetButtons}>
            <Button title="Cancel" variant="secondary" onPress={onClose} style={styles.flex1} disabled={saving} />
            <Button title={adding ? 'Add booker' : 'Save'} onPress={save} loading={saving} style={styles.flex1} />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function MemberCard({ member, onPress }: { member: TeamMember; onPress: () => void }) {
  return (
    <PressableScale style={[styles.card, !member.isActive && styles.cardInactive]} onPress={onPress}>
      <View style={[styles.avatar, !member.isActive && { backgroundColor: colors.surfaceMuted }]}>
        <Text style={[styles.avatarText, !member.isActive && { color: colors.textMuted }]}>{initialsOf(member.name)}</Text>
      </View>
      <View style={styles.cardMain}>
        <Text style={styles.name} numberOfLines={1}>
          {member.name}
        </Text>
        <Text style={styles.meta} numberOfLines={1}>
          @{member.username}
          {member.isActive ? (member.lastOrderAt ? ` · last order ${formatDate(member.lastOrderAt)}` : ' · no orders yet') : ' · deactivated'}
        </Text>
      </View>
      <View style={styles.stats}>
        <Text style={styles.sales}>Rs {formatCompactMoney(member.monthSales)}</Text>
        <Text style={styles.orders}>
          {member.monthOrders} order{member.monthOrders === 1 ? '' : 's'}
        </Text>
      </View>
    </PressableScale>
  );
}

// The owner's team of bookers: who they are, what each has booked this
// month, and the account controls - add, reset a password, deactivate.
// Adding is a Pro feature.
export function TeamScreen() {
  const { isPro } = usePlan();
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [canAdd, setCanAdd] = useState(false);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [form, setForm] = useState<FormMode | null>(null);
  const [selected, setSelected] = useState<TeamMember | null>(null);
  const [paywall, setPaywall] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await getTeam();
      setMembers(data.members);
      setCanAdd(data.canAdd);
      setStatus('ready');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  function startAdd() {
    if (!isPro) {
      setPaywall(true);
      return;
    }
    if (!canAdd) {
      Alert.alert('Team is full', `A team can have ${TEAM_LIMIT} active bookers. Deactivate one to add another.`);
      return;
    }
    setForm({ kind: 'add' });
  }

  async function setActive(member: TeamMember, isActive: boolean) {
    try {
      await updateTeamMember(member.id, { isActive });
      await load();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 402) setPaywall(true);
      else Alert.alert('Could not update', err instanceof Error ? err.message : 'Something went wrong.');
    }
  }

  const active = members.filter((member) => member.isActive).length;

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
        <View style={styles.intro}>
          <Ionicons name="people" size={22} color={colors.primary} />
          <Text style={styles.introText}>
            Your bookers sign in with their own username, book orders into your business, collect payments and walk the routes
            you plan. You see everything they do; they see only their own orders.
          </Text>
        </View>

        {!isPro ? (
          <Banner kind="info">Adding bookers is part of Pro. Existing bookers keep working on any plan.</Banner>
        ) : null}

        {status === 'loading' ? (
          <ActivityIndicator style={styles.loading} size="large" color={colors.primary} />
        ) : status === 'error' ? (
          <ErrorState message={`Could not load your team: ${error}`} onRetry={load} />
        ) : (
          <>
            <Text style={styles.count}>
              {active} of {TEAM_LIMIT} active bookers · this month
            </Text>
            {members.length === 0 ? (
              <EmptyState icon="people-outline" title="No bookers yet" message="Add the people who book orders for you." />
            ) : (
              members.map((member) => <MemberCard key={member.id} member={member} onPress={() => setSelected(member)} />)
            )}
          </>
        )}

        <Button title="Add a booker" icon="person-add-outline" onPress={startAdd} style={styles.add} />
      </ScrollView>

      {form ? <MemberForm mode={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); load(); }} /> : null}

      <ActionSheet
        visible={selected !== null}
        title={selected?.name ?? ''}
        subtitle={selected ? `@${selected.username}${selected.phone ? ` · ${selected.phone}` : ''}` : undefined}
        onClose={() => setSelected(null)}
        actions={
          selected
            ? [
                {
                  icon: 'map-outline' as const,
                  label: 'Plan their route',
                  onPress: () => router.push(`/route?bookerId=${selected.id}`),
                },
                {
                  icon: 'receipt-outline' as const,
                  label: 'Their sales this month',
                  onPress: () => router.push(`/reports?bookerId=${selected.id}`),
                },
                { icon: 'key-outline' as const, label: 'Set a new password', onPress: () => setForm({ kind: 'password', member: selected }) },
                selected.isActive
                  ? {
                      icon: 'person-remove-outline' as const,
                      label: 'Deactivate',
                      destructive: true,
                      onPress: () =>
                        Alert.alert(
                          `Deactivate ${selected.name}?`,
                          'They are signed out at once and can’t sign in again. Their orders and payments stay in your records. You can reactivate them later.',
                          [
                            { text: 'Cancel', style: 'cancel' },
                            { text: 'Deactivate', style: 'destructive', onPress: () => setActive(selected, false) },
                          ]
                        ),
                    }
                  : { icon: 'person-add-outline' as const, label: 'Reactivate', onPress: () => setActive(selected, true) },
              ]
            : []
        }
      />

      <PaywallModal visible={paywall} reason="team" onClose={() => setPaywall(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background },
  flex1: { flex: 1 },
  content: { padding: spacing.xl, paddingBottom: spacing.xxl * 2 },
  loading: { marginTop: spacing.xxl },
  intro: {
    flexDirection: 'row',
    gap: spacing.md,
    backgroundColor: colors.primarySoft,
    borderRadius: radius.lg,
    padding: spacing.lg,
    marginBottom: spacing.lg,
  },
  introText: { flex: 1, fontSize: 13, color: colors.primaryDark, lineHeight: 19 },
  count: { fontSize: 11, fontWeight: '700', color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: spacing.sm },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: spacing.md,
    marginBottom: spacing.sm,
    ...cardShadow,
  },
  cardInactive: { opacity: 0.7 },
  avatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 15, fontWeight: '800', color: colors.primaryDark },
  cardMain: { flex: 1 },
  name: { fontSize: 15, fontWeight: '700', color: colors.text },
  meta: { fontSize: 12, color: colors.textMuted, marginTop: 2 },
  stats: { alignItems: 'flex-end' },
  sales: { fontSize: 14, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'] },
  orders: { fontSize: 11.5, color: colors.textMuted, marginTop: 2 },
  add: { marginTop: spacing.lg },
  backdrop: { flex: 1, justifyContent: 'center', padding: spacing.xl, backgroundColor: 'rgba(15, 30, 51, 0.45)' },
  sheet: { backgroundColor: colors.background, borderRadius: radius.xl, padding: spacing.xl },
  sheetTitle: { fontSize: 17, fontWeight: '800', color: colors.text, marginBottom: spacing.lg },
  sheetButtons: { flexDirection: 'row', gap: spacing.md },
});
