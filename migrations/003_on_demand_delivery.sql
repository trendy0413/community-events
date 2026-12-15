-- On-demand jobsite delivery (SPEC sections 3 and 5): a contractor orders from
-- a nearby supplier's catalog, the supplier confirms, exactly one driver takes
-- the delivery. Replaces the event and delivery slot tables of 001 and 002.
-- They only ever held demo data, which `npm run demo:reset` seeds again.
-- Add-only from here: change the schema with a new migration file.

DROP TABLE registrations, events, orders, delivery_slots;
DROP FUNCTION forbid_registration_delete();
DROP FUNCTION forbid_order_delete();

-- The organizer and attendee roles are gone; so are the demo people who had them.
DELETE FROM users WHERE roles && ARRAY['organizer', 'attendee']::text[];
ALTER TABLE users DROP CONSTRAINT users_roles_valid;
ALTER TABLE users ADD CONSTRAINT users_roles_valid CHECK (
  cardinality(roles) > 0
  AND roles <@ ARRAY['admin', 'supplier', 'contractor', 'driver']::text[]
);

-- An independent trade supplier's store. A supplier may run more than one.
CREATE TABLE stores (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id  uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  name         text NOT NULL,
  address      text NOT NULL,
  lat          double precision NOT NULL,
  lng          double precision NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stores_lat_range CHECK (lat BETWEEN -90 AND 90),
  CONSTRAINT stores_lng_range CHECK (lng BETWEEN -180 AND 180)
);

CREATE INDEX stores_supplier_id_idx ON stores (supplier_id);

-- A store's catalog. `stock` is what is on the shelf; `stock_received` is
-- everything the supplier ever added. Their difference is held by orders
-- that are not cancelled or declined (O3 checks this).
CREATE TABLE products (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL REFERENCES stores (id) ON DELETE RESTRICT,
  name            text NOT NULL,
  unit            text NOT NULL,
  price_cents     integer NOT NULL,
  stock           integer NOT NULL,
  stock_received  integer NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT products_price_not_negative CHECK (price_cents >= 0),
  -- R1 backstop: code that forgets the conditional UPDATE guard still
  -- cannot sell a box that is not on the shelf.
  CONSTRAINT products_stock_within_received CHECK (stock BETWEEN 0 AND stock_received)
);

CREATE INDEX products_store_id_idx ON products (store_id, name);

CREATE TABLE orders (
  -- Chosen by the client, so a retried request names the same order (R2).
  id                  uuid PRIMARY KEY,
  store_id            uuid NOT NULL REFERENCES stores (id) ON DELETE RESTRICT,
  contractor_id       uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  jobsite_address     text NOT NULL,
  jobsite_lat         double precision NOT NULL,
  jobsite_lng         double precision NOT NULL,
  items_cents         integer NOT NULL,
  delivery_fee_cents  integer NOT NULL,
  status              text NOT NULL DEFAULT 'placed',
  driver_id           uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at          timestamptz NOT NULL DEFAULT now(),
  confirmed_at        timestamptz,
  claimed_at          timestamptz,
  picked_up_at        timestamptz,
  delivered_at        timestamptz,
  cancelled_at        timestamptz,
  declined_at         timestamptz,
  CONSTRAINT orders_status_valid CHECK (
    status IN ('placed', 'confirmed', 'claimed', 'picked_up', 'delivered', 'cancelled', 'declined')
  ),
  CONSTRAINT orders_jobsite_lat_range CHECK (jobsite_lat BETWEEN -90 AND 90),
  CONSTRAINT orders_jobsite_lng_range CHECK (jobsite_lng BETWEEN -180 AND 180),
  CONSTRAINT orders_amounts_not_negative CHECK (items_cents >= 0 AND delivery_fee_cents >= 0),
  -- R4 backstop: a job has a driver exactly when a driver has taken it.
  CONSTRAINT orders_driver_matches_status CHECK (
    (status IN ('claimed', 'picked_up', 'delivered')) = (driver_id IS NOT NULL)
  ),
  CONSTRAINT orders_delivered_at_matches_status CHECK ((status = 'delivered') = (delivered_at IS NOT NULL)),
  CONSTRAINT orders_cancelled_at_matches_status CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CONSTRAINT orders_declined_at_matches_status CHECK ((status = 'declined') = (declined_at IS NOT NULL))
);

CREATE INDEX orders_store_id_idx ON orders (store_id, created_at DESC);
CREATE INDEX orders_contractor_id_idx ON orders (contractor_id, created_at DESC);
CREATE INDEX orders_driver_id_idx ON orders (driver_id) WHERE driver_id IS NOT NULL;
CREATE INDEX orders_open_jobs_idx ON orders (created_at) WHERE status = 'confirmed';

CREATE TABLE order_lines (
  order_id          uuid NOT NULL REFERENCES orders (id) ON DELETE RESTRICT,
  product_id        uuid NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
  quantity          integer NOT NULL,
  -- The price when the order was placed; a later price change does not move it.
  unit_price_cents  integer NOT NULL,
  PRIMARY KEY (order_id, product_id),
  CONSTRAINT order_lines_quantity_range CHECK (quantity BETWEEN 1 AND 99),
  CONSTRAINT order_lines_price_not_negative CHECK (unit_price_cents >= 0)
);

CREATE INDEX order_lines_product_id_idx ON order_lines (product_id);

-- Orders and their lines are history: they are cancelled or declined, never
-- deleted. A row delete would change the stock that orders hold without
-- giving it back. (TRUNCATE does not fire row triggers; only the demo reset
-- and the test setup use it, and both empty every table at once.)
CREATE FUNCTION forbid_order_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'orders are never deleted; cancel them instead'
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER orders_no_delete
  BEFORE DELETE ON orders
  FOR EACH ROW EXECUTE FUNCTION forbid_order_delete();

CREATE TRIGGER order_lines_no_delete
  BEFORE DELETE ON order_lines
  FOR EACH ROW EXECUTE FUNCTION forbid_order_delete();
