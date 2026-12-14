import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/form/Button';
import { Chip } from '@/components/ui/Chip';
import { SearchField } from '@/components/ui/SearchField';
import { listCustomerAreas, listCustomers, type Customer } from '@/lib/api/customers';
import { colors, formatMoney, radius, spacing } from '@/lib/theme';

// Picks shops to add to a route: search, narrow by area or to shops with
// dues, tick as many as needed (or every one shown), add them in one go.
// Shops already on the route are marked and can't be picked twice.
export function AddShopsModal({
  visible,
  onClose,
  onAdd,
  alreadyOnRoute,
}: {
  visible: boolean;
  onClose: () => void;
  onAdd: (customerIds: string[]) => Promise<void>;
  alreadyOnRoute: Set<string>;
}) {
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const [area, setArea] = useState<string | null>(null);
  const [dueOnly, setDueOnly] = useState(false);
  const [areas, setAreas] = useState<{ area: string; customers: number }[]>([]);
  const [rows, setRows] = useState<Customer[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(input.trim()), 300);
    return () => clearTimeout(timer);
  }, [input]);

  useEffect(() => {
    if (!visible) return;
    listCustomerAreas()
      .then((data) => setAreas(data.areas))
      .catch(() => {});
  }, [visible]);

  const load = useCallback(async () => {
    setStatus('loading');
    try {
      const result = await listCustomers({
        isActive: true,
        limit: 100,
        search: search || undefined,
        cityArea: area ?? undefined,
        due: dueOnly,
      });
      setRows(result.customers);
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  }, [search, area, dueOnly]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (visible) load();
  }, [visible, load]);

  function close() {
    setSelected(new Set());
    setInput('');
    setArea(null);
    setDueOnly(false);
    onClose();
  }

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const pickable = rows.filter((row) => !alreadyOnRoute.has(row.id));
  const allShownSelected = pickable.length > 0 && pickable.every((row) => selected.has(row.id));

  async function add() {
    setSaving(true);
    try {
      await onAdd([...selected]);
      close();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close}>
      <SafeAreaView style={styles.safe}>
        <View style={styles.header}>
          <Pressable onPress={close} hitSlop={10} accessibilityLabel="Close">
            <Ionicons name="close" size={24} color={colors.text} />
          </Pressable>
          <Text style={styles.title}>Add shops to route</Text>
          <Pressable
            onPress={() =>
              setSelected((current) => {
                const next = new Set(current);
                for (const row of pickable) {
                  if (allShownSelected) next.delete(row.id);
                  else next.add(row.id);
                }
                return next;
              })
            }
            hitSlop={10}
            disabled={pickable.length === 0}>
            <Text style={[styles.selectAll, pickable.length === 0 && { opacity: 0.4 }]}>
              {allShownSelected ? 'Clear' : 'All shown'}
            </Text>
          </Pressable>
        </View>

        <SearchField value={input} onChangeText={setInput} placeholder="Search shop name or code" style={styles.search} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipsRow} contentContainerStyle={styles.chips}>
          <Chip label="Has dues" icon="alert-circle-outline" active={dueOnly} onPress={() => setDueOnly((value) => !value)} />
          {areas.map((item) => (
            <Chip
              key={item.area}
              icon="location-outline"
              label={`${item.area} · ${item.customers}`}
              active={area?.toLowerCase() === item.area.toLowerCase()}
              onPress={() => setArea((current) => (current?.toLowerCase() === item.area.toLowerCase() ? null : item.area))}
            />
          ))}
        </ScrollView>

        {status === 'loading' ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.primary} />
          </View>
        ) : status === 'error' ? (
          <View style={styles.center}>
            <Text style={styles.muted}>Could not load customers. Check your connection.</Text>
            <Button title="Retry" variant="secondary" compact onPress={load} />
          </View>
        ) : (
          <FlatList
            data={rows}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.list}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={<Text style={[styles.muted, styles.empty]}>No matching shops.</Text>}
            renderItem={({ item }) => {
              const onRoute = alreadyOnRoute.has(item.id);
              const checked = onRoute || selected.has(item.id);
              return (
                <Pressable
                  style={({ pressed }) => [styles.row, pressed && !onRoute && { opacity: 0.7 }]}
                  onPress={() => !onRoute && toggle(item.id)}
                  disabled={onRoute}>
                  <Ionicons
                    name={checked ? 'checkbox' : 'square-outline'}
                    size={22}
                    color={onRoute ? colors.textMuted : checked ? colors.primary : colors.textMuted}
                  />
                  <View style={styles.rowMain}>
                    <Text style={[styles.rowName, onRoute && { color: colors.textMuted }]} numberOfLines={1}>
                      {item.name}
                    </Text>
                    <Text style={styles.rowMeta} numberOfLines={1}>
                      {[item.code, item.cityArea].filter(Boolean).join(' · ')}
                      {onRoute ? ' · already on route' : ''}
                    </Text>
                  </View>
                  {(item.balance ?? 0) > 0 ? <Text style={styles.due}>Rs {formatMoney(item.balance ?? 0)}</Text> : null}
                </Pressable>
              );
            }}
          />
        )}

        <View style={styles.footer}>
          <Button
            title={selected.size > 0 ? `Add ${selected.size} shop${selected.size === 1 ? '' : 's'}` : 'Select shops'}
            icon="add-circle-outline"
            onPress={add}
            disabled={selected.size === 0 || saving}
            loading={saving}
          />
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
  },
  title: { fontSize: 17, fontWeight: '700', color: colors.text },
  selectAll: { fontSize: 14, fontWeight: '700', color: colors.primary },
  search: { marginHorizontal: spacing.xl },
  chipsRow: { flexGrow: 0 },
  chips: { paddingHorizontal: spacing.xl, paddingVertical: spacing.md, gap: spacing.sm },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.xl },
  muted: { color: colors.textMuted, fontSize: 14, textAlign: 'center' },
  empty: { marginTop: spacing.xxl },
  list: { paddingHorizontal: spacing.xl, paddingBottom: spacing.lg },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowMain: { flex: 1 },
  rowName: { fontSize: 15, fontWeight: '600', color: colors.text },
  rowMeta: { fontSize: 12, color: colors.textMuted, marginTop: 2 },
  due: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.danger,
    backgroundColor: colors.dangerSoft,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.sm,
    overflow: 'hidden',
  },
  footer: {
    padding: spacing.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
  },
});
