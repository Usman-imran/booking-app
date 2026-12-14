import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { Button } from '@/components/form/Button';
import { Chip } from '@/components/ui/Chip';
import { colors, radius, spacing } from '@/lib/theme';

const QUICK_REASONS = ['Shop closed', 'Owner not available', 'No order needed', 'Will order next visit', 'Payment issue'];

// Why a visit was skipped - one tap for the usual reasons, or typed.
export function SkipVisitModal({
  visible,
  shopName,
  onClose,
  onSkip,
}: {
  visible: boolean;
  shopName: string;
  onClose: () => void;
  onSkip: (note: string | null) => Promise<void>;
}) {
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit() {
    setSaving(true);
    try {
      await onSkip(note.trim() || null);
      setNote('');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
        <View style={styles.sheet}>
          <Text style={styles.title}>Skip {shopName}?</Text>
          <Text style={styles.subtitle}>Add a reason so the visit can be followed up.</Text>
          <View style={styles.chips}>
            {QUICK_REASONS.map((reason) => (
              <Chip key={reason} label={reason} active={note === reason} onPress={() => setNote(reason)} />
            ))}
          </View>
          <TextInput
            value={note}
            onChangeText={setNote}
            placeholder="Or type a reason (optional)"
            placeholderTextColor={colors.textMuted}
            maxLength={300}
            style={styles.input}
          />
          <View style={styles.buttons}>
            <Button title="Cancel" variant="secondary" onPress={onClose} style={styles.flex} disabled={saving} />
            <Button title="Skip visit" onPress={submit} loading={saving} style={styles.flex} />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'center', padding: spacing.xl, backgroundColor: 'rgba(15, 30, 51, 0.45)' },
  sheet: { backgroundColor: colors.surface, borderRadius: radius.xl, padding: spacing.xl },
  title: { fontSize: 17, fontWeight: '800', color: colors.text },
  subtitle: { fontSize: 13, color: colors.textMuted, marginTop: 4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.lg },
  input: {
    marginTop: spacing.lg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    fontSize: 15,
    color: colors.text,
  },
  buttons: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.lg },
  flex: { flex: 1 },
});
