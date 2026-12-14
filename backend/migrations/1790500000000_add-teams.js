/**
 * @type {import('node-pg-migrate').ColumnDefinitions | undefined}
 */
export const shorthands = undefined;

/**
 * Teams: several bookers working inside one distributor's workspace.
 *
 * Until now every account was its own isolated workspace (see
 * add-owner-scoping), and an order's owner was simply its booker. A Pro
 * account can now add team members - bookers who sign in with their own
 * username and password but book against the OWNER's customers, products,
 * targets and order sequence.
 *
 * `users.workspace_id` says whose workspace an account works in: NULL for
 * an owner (the account that registered), the owner's id for a team member.
 * One level only - a team member can't have members of their own, which the
 * trigger below enforces, since a CHECK can't look at another row.
 *
 * Orders get an explicit `owner_id`, because owner and booker are no longer
 * the same person. Every existing order was booked by its owner, so it is
 * backfilled from booker_id. Order numbers become unique per WORKSPACE
 * (they come from the owner's one daily sequence); the idempotency key
 * stays per booker, since each device generates its own.
 *
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @returns {Promise<void> | void}
 */
export const up = (pgm) => {
  pgm.addColumn('users', {
    workspace_id: { type: 'uuid', references: 'users', onDelete: 'RESTRICT' },
  });
  pgm.addConstraint('users', 'users_workspace_not_self', { check: 'workspace_id IS NULL OR workspace_id <> id' });
  pgm.createIndex('users', 'workspace_id');

  // A member's workspace must be an owner's, never another member's.
  pgm.sql(`
    CREATE FUNCTION users_workspace_is_owner() RETURNS trigger AS $$
    BEGIN
      IF NEW.workspace_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM users WHERE id = NEW.workspace_id AND workspace_id IS NOT NULL
      ) THEN
        RAISE EXCEPTION 'A team member cannot own a team' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.workspace_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM users WHERE workspace_id = NEW.id
      ) THEN
        RAISE EXCEPTION 'An account with team members cannot join another team' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER users_workspace_is_owner
      BEFORE INSERT OR UPDATE OF workspace_id ON users
      FOR EACH ROW EXECUTE FUNCTION users_workspace_is_owner();
  `);

  pgm.addColumn('orders', {
    owner_id: { type: 'uuid', references: 'users', onDelete: 'RESTRICT' },
  });
  pgm.sql('UPDATE orders SET owner_id = booker_id WHERE owner_id IS NULL');
  pgm.alterColumn('orders', 'owner_id', { notNull: true });

  // An insert that leaves owner_id out gets the booker's workspace. The
  // backend before this change doesn't know the column, and it keeps
  // serving between this migration and the deploy of the new code; without
  // this every order it books would fail the NOT NULL.
  pgm.sql(`
    CREATE FUNCTION orders_default_owner() RETURNS trigger AS $$
    BEGIN
      IF NEW.owner_id IS NULL THEN
        SELECT COALESCE(workspace_id, id) INTO NEW.owner_id FROM users WHERE id = NEW.booker_id;
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER orders_default_owner
      BEFORE INSERT ON orders
      FOR EACH ROW EXECUTE FUNCTION orders_default_owner();
  `);
  pgm.createIndex('orders', ['owner_id', 'status']);

  pgm.dropConstraint('orders', 'orders_booker_order_number_key');
  pgm.addConstraint('orders', 'orders_owner_order_number_key', { unique: ['owner_id', 'order_number'] });
};

/**
 * Only reversible while no workspace has team members (their orders would
 * otherwise lose the owner they are scoped by).
 *
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.sql('DROP TRIGGER IF EXISTS orders_default_owner ON orders; DROP FUNCTION IF EXISTS orders_default_owner();');
  pgm.dropConstraint('orders', 'orders_owner_order_number_key');
  pgm.addConstraint('orders', 'orders_booker_order_number_key', { unique: ['booker_id', 'order_number'] });
  pgm.dropIndex('orders', ['owner_id', 'status']);
  pgm.dropColumn('orders', 'owner_id');

  pgm.sql('DROP TRIGGER users_workspace_is_owner ON users; DROP FUNCTION users_workspace_is_owner();');
  pgm.dropIndex('users', 'workspace_id');
  pgm.dropConstraint('users', 'users_workspace_not_self');
  pgm.dropColumn('users', 'workspace_id');
};
