ALTER TABLE orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'manual' CHECK(payment_method IN ('manual','autogopay'));
CREATE TABLE payment_settings (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)));
INSERT INTO payment_settings(id,enabled) VALUES(1,0);
CREATE TABLE autogopay_payments (
 order_id TEXT PRIMARY KEY REFERENCES orders(id),
 transaction_id TEXT UNIQUE, provider_order_id TEXT UNIQUE,
 amount INTEGER NOT NULL, qr_string TEXT, expiry_time TEXT,
 state TEXT NOT NULL CHECK(state IN ('generating','pending','settlement','expire','cancel')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX autogopay_pending ON autogopay_payments(state,created_at);
