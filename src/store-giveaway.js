const inviteId = /^[a-f0-9]{32}$/;
const isTelegramBuyer = value => typeof value==='string' && /^tg:[1-9]\d{0,19}$/.test(value);
const giftQuery = `SELECT g.*,o.id AS order_id,o.buyer AS claimed_by,
 CASE WHEN o.id IS NOT NULL THEN 'claimed' WHEN g.revoked_at IS NOT NULL THEN 'revoked'
 WHEN g.expires_at<=CURRENT_TIMESTAMP THEN 'expired' ELSE 'available' END AS state
 FROM giveaways g LEFT JOIN orders o ON o.giveaway_id=g.id`;

export async function giveawayRoute(db, {id, sub, method, params, input, ensureCustomer, hash, fail}) {
  const sql = (query, ...args) => db.prepare(query).bind(...args);
  const gift = () => sql(giftQuery+' WHERE g.id=?',id).first();

  if (method==='GET' && !id) {
    return {items:(await db.prepare(giftQuery+' ORDER BY g.created_at DESC,g.id DESC LIMIT 100').all()).results};
  }
  if (method==='GET' && id==='history' && !sub) {
    const buyer=params.get('buyer');
    if (!isTelegramBuyer(buyer)) fail(400,'ID Telegram tidak valid.');
    const result=await sql(`SELECT * FROM orders WHERE buyer=? AND giveaway_id IS NOT NULL ORDER BY created_at DESC,id DESC LIMIT 20`,buyer).all();
    return {items:result.results};
  }
  if (method==='POST' && !id) {
    const data=await input();
    if (typeof data.variantId!=='string' || !/^[a-z0-9-]{1,64}$/.test(data.variantId) ||
      typeof data.key!=='string' || !data.key || data.key.length>250 ||
      (data.recipient!==null && !isTelegramBuyer(data.recipient))) fail(400,'Data Giveaway tidak valid.');
    const token=crypto.randomUUID().replaceAll('-','');
    await sql(`INSERT INTO giveaways(id,request_key,variant_id,product,variant,delivery_mode,recipient)
      SELECT ?,?,v.id,c.name,v.name,v.delivery_mode,? FROM variants v JOIN categories c ON c.id=v.category_id
      WHERE v.id=? AND c.deleted=0 AND v.archived=0 AND v.supplier_id IS NULL ON CONFLICT(request_key) DO NOTHING`,token,data.key,data.recipient,data.variantId).run();
    const row=await sql(giftQuery+' WHERE g.request_key=?',data.key).first();
    if (!row && await sql('SELECT id FROM variants WHERE id=? AND supplier_id IS NOT NULL',data.variantId).first()) {
      fail(409,'Giveaway hanya mendukung varian manual atau stok lokal.');
    }
    if (!row || row.variant_id!==data.variantId || row.recipient!==data.recipient) fail(409,'Varian atau permintaan Giveaway berubah. Pilih ulang dari katalog.');
    return row;
  }
  if (!inviteId.test(id || '')) fail(404,'Link Giveaway tidak ditemukan.');
  if (method==='GET' && !sub) {
    const row=await gift();
    if (!row) fail(404,'Link Giveaway tidak ditemukan.');
    return row;
  }
  if (method==='POST' && sub==='revoke') {
    await sql(`UPDATE giveaways SET revoked_at=CURRENT_TIMESTAMP WHERE id=? AND revoked_at IS NULL
      AND expires_at>CURRENT_TIMESTAMP AND NOT EXISTS(SELECT 1 FROM orders WHERE giveaway_id=?)`,id,id).run();
    const row=await gift();
    if (!row) fail(404,'Link Giveaway tidak ditemukan.');
    return row;
  }
  if (!(method==='GET' && sub==='preview') && !(method==='POST' && sub==='claim')) fail(404,'Endpoint Giveaway tidak ditemukan.');

  const buyer=method==='GET' ? params.get('buyer') : (await input()).buyer;
  if (!isTelegramBuyer(buyer)) fail(400,'ID Telegram tidak valid.');
  const eligibility=async () => {
    const row=await gift();
    if (!row) fail(404,'Link Giveaway tidak ditemukan.');
    if (row.recipient && row.recipient!==buyer) fail(403,'Link Giveaway ini khusus untuk penerima yang ditentukan admin.');
    if (row.claimed_by===buyer) return {order:await sql('SELECT * FROM orders WHERE id=?',row.order_id).first()};
    if (row.state==='claimed') fail(409,'Giveaway ini sudah diklaim.');
    if (row.state==='revoked') fail(409,'Link Giveaway ini sudah dicabut.');
    if (row.state==='expired') fail(409,'Link Giveaway ini sudah kedaluwarsa.');
    if (await sql('SELECT id FROM variants WHERE id=? AND supplier_id IS NOT NULL',row.variant_id).first()) {
      fail(409,'Varian supplier belum mendukung Giveaway.');
    }
    return {product:row.product,variant:row.variant,deliveryMode:row.delivery_mode,expiresAt:row.expires_at};
  };
  const preview=await eligibility();
  if (method==='GET' || preview.order) return preview;

  await ensureCustomer(buyer);
  const key='giveaway:'+id;
  const orderId='MZ-'+(await hash(key)).slice(0,16).toUpperCase();
  try {
    // A single insert consumes the unique link and runs the existing stock reservation trigger.
    await sql(`INSERT INTO orders(id,request_key,buyer,variant_id,product,variant,terms,unit_price,quantity,total,status,qris_version,delivery_mode,payment_method,giveaway_id)
      SELECT ?,?,?,v.id,c.name,v.name,v.terms,0,1,0,'processing','giveaway',v.delivery_mode,'manual',g.id
      FROM giveaways g JOIN variants v ON v.id=g.variant_id JOIN categories c ON c.id=v.category_id
      WHERE g.id=? AND (g.recipient IS NULL OR g.recipient=?) AND g.revoked_at IS NULL AND g.expires_at>CURRENT_TIMESTAMP
      AND NOT EXISTS(SELECT 1 FROM orders WHERE giveaway_id=g.id)
      AND c.deleted=0 AND v.archived=0 AND v.supplier_id IS NULL AND v.delivery_mode=g.delivery_mode AND (v.delivery_mode='auto' OR v.ready=1)`,
    orderId,key,buyer,id,buyer).run();
  } catch (error) {
    const status=await eligibility();
    if (status.order) return status;
    if (error.message.includes('STOCK_UNAVAILABLE')) fail(409,'Stok Giveaway habis. Coba lagi sebelum link kedaluwarsa.');
    if (error.message.includes('UNIQUE') && await sql("SELECT id FROM orders WHERE buyer=? AND status NOT IN ('completed','cancelled','refunded')",buyer).first()) {
      fail(409,'Kamu masih punya pesanan aktif. Selesaikan pesanan itu sebelum mengklaim Giveaway.');
    }
    throw error;
  }
  const status=await eligibility();
  if (status.order) return status;
  const current=await sql(`SELECT v.ready,v.delivery_mode FROM giveaways g JOIN variants v ON v.id=g.variant_id
    JOIN categories c ON c.id=v.category_id WHERE g.id=? AND c.deleted=0 AND v.archived=0`,id).first();
  if (!current || current.delivery_mode!==preview.deliveryMode) fail(409,'Varian Giveaway berubah atau sudah dihapus. Minta admin membuat link baru.');
  fail(409,'Varian Giveaway belum Ready. Coba lagi sebelum link kedaluwarsa.');
}
