CREATE TABLE supplier_profiles (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  payload TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0
);

ALTER TABLE variants ADD COLUMN supplier_id TEXT REFERENCES supplier_profiles(id);
ALTER TABLE variants ADD COLUMN supplier_sku TEXT;
ALTER TABLE variants ADD COLUMN supplier_max_cost INTEGER;

ALTER TABLE orders ADD COLUMN supplier_id TEXT REFERENCES supplier_profiles(id);
ALTER TABLE orders ADD COLUMN supplier_sku TEXT;
ALTER TABLE orders ADD COLUMN supplier_cost INTEGER;
ALTER TABLE orders ADD COLUMN supplier_state TEXT CHECK(supplier_state IN ('reserved','sending','checking','delivered','attention','uncertain'));
ALTER TABLE orders ADD COLUMN supplier_ref TEXT;
CREATE INDEX supplier_orders ON orders(supplier_id,supplier_state,status);

-- Refuse legacy inserts that could skip the deposit check, including Giveaway.
CREATE TRIGGER supplier_order_requires_quote BEFORE INSERT ON orders
WHEN EXISTS(SELECT 1 FROM variants WHERE id=NEW.variant_id AND supplier_id IS NOT NULL)
  AND (NEW.supplier_id IS NULL OR NEW.supplier_cost IS NULL OR NEW.supplier_state IS NOT 'reserved')
BEGIN
  SELECT RAISE(ABORT, 'SUPPLIER_QUOTE_REQUIRED');
END;

-- Invalidate balance observations made before an upstream purchase could change the balance.
CREATE TRIGGER supplier_balance_changed AFTER UPDATE OF supplier_state ON orders
WHEN NEW.supplier_id IS NOT NULL AND OLD.supplier_state IS NOT NEW.supplier_state
  AND (NEW.supplier_state='sending' OR OLD.supplier_state IN ('sending','checking','uncertain'))
BEGIN
  UPDATE supplier_profiles SET revision=revision+1 WHERE id=NEW.supplier_id;
END;
ALTER TABLE orders ADD COLUMN supplier_checked_at TEXT;
