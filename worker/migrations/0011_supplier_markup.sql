ALTER TABLE variants ADD COLUMN supplier_markup INTEGER CHECK(supplier_markup>=0);
ALTER TABLE orders ADD COLUMN supplier_unit_cost INTEGER CHECK(supplier_unit_cost>=0);
