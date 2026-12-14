/**
 * @type {import('node-pg-migrate').ColumnDefinitions | undefined}
 */
export const shorthands = undefined;

/**
 * Notifications: telling the distributor what their team is doing.
 *
 * `notifications` is the in-app feed - the bell on the Home screen. Every
 * notification is written here first, so it reaches the user even on a
 * phone where push isn't set up or permission was refused.
 *
 * `push_tokens` are the Expo push tokens of the devices a user is signed
 * in on. A notification is also pushed to each of them; a token the push
 * service reports as no longer registered is deleted.
 *
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @returns {Promise<void> | void}
 */
export const up = (pgm) => {
  pgm.createTable('notifications', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    user_id: { type: 'uuid', notNull: true, references: 'users', onDelete: 'CASCADE' },
    type: { type: 'varchar(40)', notNull: true },
    title: { type: 'varchar(150)', notNull: true },
    body: { type: 'varchar(500)', notNull: true },
    // Where tapping it should go, e.g. { "orderId": "..." }.
    data: { type: 'jsonb', notNull: true, default: '{}' },
    read_at: { type: 'timestamptz' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });
  pgm.createIndex('notifications', ['user_id', 'created_at']);
  pgm.createIndex('notifications', 'user_id', { name: 'notifications_unread_idx', where: 'read_at IS NULL' });

  pgm.createTable('push_tokens', {
    token: { type: 'varchar(255)', primaryKey: true },
    user_id: { type: 'uuid', notNull: true, references: 'users', onDelete: 'CASCADE' },
    platform: { type: 'varchar(20)' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    last_seen_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });
  pgm.createIndex('push_tokens', 'user_id');
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.dropTable('push_tokens');
  pgm.dropTable('notifications');
};
