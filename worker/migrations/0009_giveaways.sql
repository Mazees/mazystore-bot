CREATE TABLE giveaways (
 id TEXT PRIMARY KEY,
 request_key TEXT NOT NULL UNIQUE,
 variant_id TEXT NOT NULL,
 product TEXT NOT NULL,
 variant TEXT NOT NULL,
 delivery_mode TEXT NOT NULL CHECK(delivery_mode IN ('manual','auto')),
 recipient TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 expires_at TEXT NOT NULL DEFAULT (datetime('now','+1 day')),
 revoked_at TEXT
);

ALTER TABLE orders ADD COLUMN giveaway_id TEXT REFERENCES giveaways(id);
CREATE UNIQUE INDEX one_order_per_giveaway ON orders(giveaway_id) WHERE giveaway_id IS NOT NULL;
CREATE INDEX buyer_giveaway_history ON orders(buyer,created_at DESC,id DESC) WHERE giveaway_id IS NOT NULL;
