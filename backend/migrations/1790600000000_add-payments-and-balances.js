/**
 * @type {import('node-pg-migrate').ColumnDefinitions | undefined}
 */
export const shorthands = undefined;

/**
 * Customer balances and payment collection.
 *
 * A shop's balance is what it owes the distributor:
 *
 *     opening balance + submitted orders - payments received
 *
 * Submitted orders use exactly the valid-sale rule of models/report.js
 * (drafts and cancelled orders owe nothing), so a balance and a sales
 * report can never disagree about what was sold. The balance itself is
 * never stored - it is computed from these rows every time - so there is
 * no running total to drift out of step.
 *
 * `customers.opening_balance` is what the shop already owed when it was
 * added to the app (dues carried over from a paper ledger). It may be
 * negative: an advance the shop paid before its first order here.
 *
 * `payments` are money received from a shop. A payment is never deleted
 * or edited - like a submitted order, it is part of the record. A mistake
 * is VOIDED (voided_at/voided_by/void_reason), which takes it out of the
 * balance while keeping it visible in the statement.
 *
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @returns {Promise<void> | void}
 */
export const up = (pgm) => {
  pgm.addColumn('customers', {
    opening_balance: {
      type: 'numeric(14,2)',
      notNull: true,
      default: 0,
      check: 'opening_balance BETWEEN -999999999999.99 AND 999999999999.99',
    },
  });

  pgm.createTable('payments', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    // The workspace the payment belongs to, like every other business row.
    owner_id: { type: 'uuid', notNull: true, references: 'users', onDelete: 'RESTRICT' },
    customer_id: { type: 'uuid', notNull: true, references: 'customers', onDelete: 'RESTRICT' },
    // Who collected it - the owner or one of their team.
    received_by: { type: 'uuid', notNull: true, references: 'users', onDelete: 'RESTRICT' },
    amount: { type: 'numeric(14,2)', notNull: true, check: 'amount > 0' },
    method: {
      type: 'varchar(20)',
      notNull: true,
      default: 'cash',
      check: "method IN ('cash', 'bank', 'cheque', 'online', 'other')",
    },
    // Cheque number, bank reference, transaction id...
    reference: { type: 'varchar(100)' },
    notes: { type: 'varchar(500)' },
    // The day the money changed hands, which a booker may enter a day late.
    paid_on: { type: 'date', notNull: true, default: pgm.func('CURRENT_DATE') },
    // An idempotency key from the app, so a retried save can't record the
    // same cash twice. Unique per collector, like orders.client_ref.
    client_ref: { type: 'uuid' },
    voided_at: { type: 'timestamptz' },
    voided_by: { type: 'uuid', references: 'users', onDelete: 'RESTRICT' },
    void_reason: { type: 'varchar(300)' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });

  // Voided means all three of the void columns, or none of them.
  pgm.addConstraint('payments', 'payments_void_consistent', {
    check: '(voided_at IS NULL AND voided_by IS NULL) OR (voided_at IS NOT NULL AND voided_by IS NOT NULL)',
  });
  pgm.addConstraint('payments', 'payments_collector_client_ref_key', { unique: ['received_by', 'client_ref'] });
  pgm.createIndex('payments', ['owner_id', 'customer_id']);
  pgm.createIndex('payments', ['owner_id', 'paid_on']);

  // The balance query sums a customer's submitted orders.
  pgm.createIndex('orders', ['customer_id', 'status']);
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.dropIndex('orders', ['customer_id', 'status']);
  pgm.dropTable('payments');
  pgm.dropColumn('customers', 'opening_balance');
};
