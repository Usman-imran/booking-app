import { Ionicons } from '@expo/vector-icons';
import { randomUUID } from 'expo-crypto';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Linking, Pressable, StyleSheet, Text, View } from 'react-native';

import { Banner } from '@/components/form/Banner';
import { Button } from '@/components/form/Button';
import { DateField, toIsoDate } from '@/components/form/DateField';
import { Field } from '@/components/form/Field';
import { FormScreen } from '@/components/form/FormScreen';
import { CustomerPickerModal } from '@/components/orders/CustomerPickerModal';
import { Chip } from '@/components/ui/Chip';
import { getCustomer, type Customer, type CustomerAccount } from '@/lib/api/customers';
import { PAYMENT_METHODS, recordPayment, type PaymentMethod } from '@/lib/api/payments';
import { useAuth } from '@/lib/auth/AuthContext';
import { useIsOnline } from '@/lib/offline/network';
import { colors, formatMoney, radius, spacing } from '@/lib/theme';

// Local 03xx numbers become 92xx for WhatsApp.
function whatsappNumber(phone: string) {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.startsWith('0')) return `92${digits.slice(1)}`;
  return digits;
}

// Records money received from a shop: amount, how it was paid, a reference
// for a cheque or transfer, and the day. The shop's balance is shown before
// and after, so the booker can tell the shopkeeper what is left. Needs a
// connection - money is never recorded on the device alone.
export function RecordPaymentScreen({ customerId }: { customerId?: string }) {
  const { user } = useAuth();
  const online = useIsOnline();
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [account, setAccount] = useState<CustomerAccount | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(toIsoDate(new Date()));
  const [notes, setNotes] = useState('');
  const [amountError, setAmountError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One key per payment the booker is entering, so a retry after a lost
  // response can't record the money twice.
  const [clientRef, setClientRef] = useState(() => randomUUID());

  async function selectCustomer(id: string) {
    setError(null);
    try {
      const data = await getCustomer(id);
      setCustomer(data.customer);
      setAccount(data.account);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the customer.');
    }
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (customerId) selectCustomer(customerId);
  }, [customerId]);

  async function save() {
    const value = Number(amount.replace(/,/g, '').trim());
    if (!amount.trim() || !Number.isFinite(value) || value <= 0 || !/^\d+(\.\d{1,2})?$/.test(amount.replace(/,/g, '').trim())) {
      setAmountError(true);
      return;
    }
    if (!customer) {
      setError('Choose the customer who paid.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await recordPayment({
        customerId: customer.id,
        amount: value,
        method,
        reference: reference.trim() || undefined,
        notes: notes.trim() || undefined,
        paidOn,
        clientRef,
      });
      setClientRef(randomUUID());
      const left = result.account.balance;
      const phone = customer.phone?.trim() || customer.alternatePhone?.trim();
      const message = [
        `${user?.companyName ?? 'Payment received'}`,
        `Received Rs ${formatMoney(value)} (${PAYMENT_METHODS.find((m) => m.value === method)?.label}${reference.trim() ? ` ${reference.trim()}` : ''}) from ${customer.name} on ${paidOn}.`,
        left > 0 ? `Balance due: Rs ${formatMoney(left)}.` : left < 0 ? `Advance: Rs ${formatMoney(-left)}.` : 'Your account is clear.',
        'Thank you!',
      ].join('\n');

      Alert.alert(
        'Payment recorded',
        `Rs ${formatMoney(value)} from ${customer.name}.\n\n${left > 0 ? `Still due: Rs ${formatMoney(left)}` : left < 0 ? `In credit: Rs ${formatMoney(-left)}` : 'Account is now clear.'}`,
        [
          ...(phone
            ? [
                {
                  text: 'Send receipt on WhatsApp',
                  onPress: () => {
                    Linking.openURL(`https://wa.me/${whatsappNumber(phone)}?text=${encodeURIComponent(message)}`).catch(() => {});
                    router.back();
                  },
                },
              ]
            : []),
          { text: 'Done', onPress: () => router.back() },
        ]
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record the payment.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormScreen>
      {!online ? (
        <Banner kind="info">You are offline. Payments are recorded on the server, so connect to save this one.</Banner>
      ) : null}
      {error ? (
        <Banner kind="error" onDismiss={() => setError(null)}>
          {error}
        </Banner>
      ) : null}

      <Text style={styles.label}>Customer</Text>
      <Pressable
        style={({ pressed }) => [styles.customer, pressed && { opacity: 0.8 }]}
        onPress={() => setPickerOpen(true)}
        accessibilityLabel="Choose customer">
        <Ionicons name="storefront-outline" size={20} color={colors.primary} />
        <View style={styles.customerText}>
          <Text style={styles.customerName} numberOfLines={1}>
            {customer ? customer.name : 'Choose a customer'}
          </Text>
          {customer && account ? (
            <Text style={[styles.customerBalance, account.balance > 0 && { color: colors.danger }]}>
              {account.balance > 0
                ? `Owes Rs ${formatMoney(account.balance)}`
                : account.balance < 0
                  ? `In credit Rs ${formatMoney(-account.balance)}`
                  : 'Nothing due'}
            </Text>
          ) : null}
        </View>
        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
      </Pressable>

      <Field
        label="Amount received (Rs)"
        required
        value={amount}
        onChangeText={(text) => {
          setAmountError(false);
          setAmount(text);
        }}
        error={amountError}
        keyboardType="decimal-pad"
        placeholder="0"
        hint={amountError ? 'Enter an amount above zero, with up to two decimals.' : undefined}
      />
      {account && account.balance > 0 ? (
        <Pressable onPress={() => setAmount(String(account.balance))} style={styles.fullAmount} hitSlop={6}>
          <Text style={styles.fullAmountText}>Full balance · Rs {formatMoney(account.balance)}</Text>
        </Pressable>
      ) : null}

      <Text style={styles.label}>Paid by</Text>
      <View style={styles.methods}>
        {PAYMENT_METHODS.map((item) => (
          <Chip key={item.value} label={item.label} active={method === item.value} onPress={() => setMethod(item.value)} />
        ))}
      </View>

      {method !== 'cash' ? (
        <Field
          label={method === 'cheque' ? 'Cheque number' : 'Reference'}
          value={reference}
          onChangeText={setReference}
          maxLength={100}
          autoCapitalize="characters"
          placeholder={method === 'cheque' ? 'e.g. 004512' : 'Transaction ID'}
        />
      ) : null}

      <View style={styles.dateRow}>
        <DateField label="Date received" value={paidOn} onChange={(value) => setPaidOn(value || toIsoDate(new Date()))} maximumDate={new Date()} clearable={false} />
      </View>

      <Field label="Notes" value={notes} onChangeText={setNotes} maxLength={500} multiline placeholder="Optional" />

      <Button title="Record payment" icon="checkmark-circle-outline" onPress={save} loading={saving} disabled={saving || !online} />

      <CustomerPickerModal
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={(picked) => {
          setPickerOpen(false);
          selectCustomer(picked.id);
        }}
      />
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 13, fontWeight: '600', color: colors.textSecondary, marginBottom: 6 },
  customer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.lg,
  },
  customerText: { flex: 1 },
  customerName: { fontSize: 16, fontWeight: '700', color: colors.text },
  customerBalance: { fontSize: 13, color: colors.success, marginTop: 2, fontWeight: '600' },
  fullAmount: { alignSelf: 'flex-start', marginTop: -spacing.sm, marginBottom: spacing.lg },
  fullAmountText: { fontSize: 13, fontWeight: '700', color: colors.primary },
  methods: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.lg },
  dateRow: { flexDirection: 'row', marginBottom: spacing.lg },
});
