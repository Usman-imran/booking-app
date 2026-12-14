/**
 * @type {import('node-pg-migrate').ColumnDefinitions | undefined}
 */
export const shorthands = undefined;

/**
 * Visit planning: the route a booker walks on a given day.
 *
 * A visit is one shop on one booker's list for one date, in the order they
 * plan to walk it (`position`). It starts `planned` and ends `visited` or
 * `skipped` (with an optional note - "shop closed", "owner away"). Booking
 * an order for the shop that day marks the visit visited and links the
 * order, so the booker doesn't have to tick it off by hand.
 *
 * The owner of a workspace may plan a route for a team member; the member
 * then sees it as their own day's list.
 *
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @returns {Promise<void> | void}
 */
export const up = (pgm) => {
  pgm.createTable('visits', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    owner_id: { type: 'uuid', notNull: true, references: 'users', onDelete: 'RESTRICT' },
    // Whose route it is.
    booker_id: { type: 'uuid', notNull: true, references: 'users', onDelete: 'RESTRICT' },
    customer_id: { type: 'uuid', notNull: true, references: 'customers', onDelete: 'RESTRICT' },
    visit_date: { type: 'date', notNull: true },
    position: { type: 'integer', notNull: true, default: 0 },
    status: {
      type: 'varchar(20)',
      notNull: true,
      default: 'planned',
      check: "status IN ('planned', 'visited', 'skipped')",
    },
    note: { type: 'varchar(300)' },
    // The order booked on this visit, if any. A deleted draft just unlinks.
    order_id: { type: 'uuid', references: 'orders', onDelete: 'SET NULL' },
    completed_at: { type: 'timestamptz' },
    created_by: { type: 'uuid', notNull: true, references: 'users', onDelete: 'RESTRICT' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    updated_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });

  // A shop appears once on a booker's list for a day.
  pgm.addConstraint('visits', 'visits_booker_day_customer_key', {
    unique: ['booker_id', 'visit_date', 'customer_id'],
  });
  // Planned visits carry no completion time; finished ones always do.
  pgm.addConstraint('visits', 'visits_completion_consistent', {
    check: "(status = 'planned') = (completed_at IS NULL)",
  });
  pgm.createIndex('visits', ['owner_id', 'visit_date']);

  pgm.createTrigger(
    'visits',
    'set_visits_updated_at',
    { when: 'BEFORE', operation: 'UPDATE', level: 'ROW', language: 'plpgsql' },
    `
    BEGIN
      NEW.updated_at = now();
      RETURN NEW;
    END;
    `
  );
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.dropTable('visits');
  pgm.dropFunction('set_visits_updated_at', []);
};
