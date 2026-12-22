import { validateDeliveryTemplate } from './delivery-message.js';
import { inventoryRoute } from './store-inventory.js';
import { paymentDue, unpublishedAutoQr } from './payment-deadline.js';
import { giveawayRoute } from './store-giveaway.js';

class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
const fail = (status, message, code) => { throw new HttpError(status, message, code); };
const text = (value, max = 2000) => typeof value === 'string' && value.length > 0 && value.length <= max;
const isBuyer = value => text(value, 100) && /^(?:tg:[1-9]\d*|\d+@(s\.whatsapp\.net|lid))$/.test(value);
const hash = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), b => b.toString(16).padStart(2, '0')).join('');
const sql = (db, query, ...args) => db.prepare(query).bind(...args);

function adminDateRange(params) {
  const from = params.get('from') ?? params.get('to');
  const to = params.get('to') ?? from;
  if (from === null) return null;
  const midnight = date => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(400, 'Tanggal harus YYYY-MM-DD.');
    const utc = new Date(date + 'T00:00:00Z');
    if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0,10) !== date) fail(400, 'Tanggal tidak valid.');
    return utc.getTime()-7*3600000;
  };
  const start = midnight(from), end = midnight(to);
  if (end < start) fail(400, 'Tanggal akhir harus sama atau setelah tanggal awal.');
  const sqliteTime = ms => new Date(ms).toISOString().slice(0,19).replace('T',' ');
  return { from, to, start:sqliteTime(start), end:sqliteTime(end+86400000) };
}

async function customer(db, buyer) {
  if (!isBuyer(buyer)) fail(400, 'Identitas buyer tidak valid.');
  const conversation = `C${(await hash(buyer)).slice(0, 16).toUpperCase()}`;
  const [,customers,orders,purchases] = await db.batch([
    sql(db, 'INSERT OR IGNORE INTO customers(buyer,conversation_id) VALUES (?,?)', buyer, conversation),
    sql(db, 'SELECT * FROM customers WHERE buyer=?', buyer),
    sql(db, "SELECT * FROM orders WHERE buyer=? AND status NOT IN ('completed','cancelled','refunded')", buyer),
    sql(db,"SELECT COUNT(*) AS count,COALESCE(SUM(total),0) AS total FROM orders WHERE buyer=? AND status='completed' AND total>0 AND giveaway_id IS NULL",buyer),
  ]);
  const row=customers.results[0];
  return { ...row, purchases:purchases.results[0], session: JSON.parse(row.session), order:orders.results[0] || null };
}

async function bodyOf(request, limit = 16000) {
  const raw = JSON.stringify(request.body);
  if (!raw || raw.length > limit) fail(413, 'Permintaan terlalu besar.');
  const body = JSON.parse(raw);
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Body harus berupa object JSON.');
  return body;
}

export async function storeRequest(db, pathName, method, body) {
  const url = new URL(pathName, 'https://store.local');
  const path = ['v1', ...url.pathname.split('/').filter(Boolean).map(decodeURIComponent)];
  const request = { url: url.href, method, body };
  const [, resource, id, sub] = path;
  if (resource === 'giveaways') return giveawayRoute(db,{id,sub,method,params:url.searchParams,
    input:()=>bodyOf(request),ensureCustomer:buyer=>customer(db,buyer),hash,fail});
  if (['stock','deliveries'].includes(resource)) return inventoryRoute(request,db,path,bodyOf,hash);
  if (resource === 'admin' && method === 'GET') {
    if (id === 'recipients') {
      const after = url.searchParams.get('after') || '';
      if (after && !isBuyer(after)) fail(400, 'Cursor penerima tidak valid.');
      const rows = await sql(db, "SELECT buyer FROM customers WHERE buyer>? AND buyer LIKE 'tg:%' ORDER BY buyer LIMIT 201", after).all();
      return { items: rows.results.slice(0,200).map(row => row.buyer), hasNext: rows.results.length > 200 };
    }
    if (id === 'summary') return db.prepare(`SELECT
      COALESCE(SUM(status='review'),0) AS review,
      COALESCE(SUM(status='processing'),0) AS processing,
      COALESCE(SUM(cancel_requested=1 AND status NOT IN ('completed','cancelled','refunded')),0) AS cancellations
      FROM orders WHERE buyer LIKE 'tg:%'`).first();
    if (id === 'revenue') {
      const range = adminDateRange(url.searchParams);
      if (!range) fail(400, 'Isi tanggal omzet.');
      const totals = await sql(db, `SELECT
        COUNT(CASE WHEN a.action='approve' THEN 1 END) AS pembayaran_disetujui,
        COUNT(CASE WHEN a.action='refund_complete' THEN 1 END) AS refund_selesai,
        COALESCE(SUM(CASE WHEN a.action='approve' THEN o.total ELSE 0 END),0) AS omzet_kotor_rp,
        COALESCE(SUM(CASE WHEN a.action='refund_complete' THEN o.total ELSE 0 END),0) AS refund_rp
        FROM order_actions a JOIN orders o ON o.id=a.order_id
        WHERE a.action IN ('approve','refund_complete') AND a.created_at>=? AND a.created_at<?`, range.start, range.end).first();
      return { dari:range.from, sampai:range.to, zona:'Asia/Jakarta', ...totals,
        penerimaan_bersih_rp:totals.omzet_kotor_rp-totals.refund_rp };
    }
    if (id === 'orders') {
      const filters = {
        all: '1=1', review: "status='review'", processing: "status='processing'",
        supplier_attention: "status='processing' AND supplier_state IN ('attention','uncertain')",
        cancellation: "cancel_requested=1 AND status NOT IN ('completed','cancelled','refunded')",
        refund: "status='refund_pending'", awaiting_payment: "status='awaiting_payment'",
        awaiting_proof: "status='awaiting_proof'", completed: "status='completed'",
        cancelled: "status='cancelled'", refunded: "status='refunded'",
      };
      const status = url.searchParams.get('filter') || 'all';
      if (!Object.hasOwn(filters,status)) fail(400, 'Filter tidak valid.');
      const range = adminDateRange(url.searchParams);
      const clause = range ? ' AND created_at>=? AND created_at<?' : '';
      const query = db.prepare('SELECT * FROM orders WHERE ' + filters[status] + clause + ' ORDER BY created_at DESC,id DESC');
      const result = await (range ? query.bind(range.start,range.end) : query).all();
      return { items: result.results };
    }
  }
  if (resource === 'catalog' && method === 'GET') {
    const [categories, variants, groups] = await db.batch([
      db.prepare('SELECT * FROM categories WHERE deleted=0 ORDER BY name COLLATE NOCASE, id'),
      db.prepare(`SELECT v.*,(SELECT COUNT(*) FROM inventory WHERE variant_id=v.id AND state='available') AS stock_available,(SELECT COUNT(*) FROM inventory WHERE variant_id=v.id AND state='reserved') AS stock_reserved,(SELECT COUNT(*) FROM inventory WHERE variant_id=v.id AND state='sold') AS stock_sold FROM variants v JOIN categories c ON c.id=v.category_id WHERE c.deleted=0 AND v.archived=0 ORDER BY v.category_id,v.price,v.name COLLATE NOCASE,v.id`),
      db.prepare('SELECT id,name,version FROM catalog_groups ORDER BY name COLLATE NOCASE,id'),
    ]);
    return { categories: categories.results, variants: variants.results, groups: groups.results };
  }
  if (resource === 'catalog-groups' && method === 'POST' && !sub) {
    const data=await bodyOf(request);
    const name=typeof data.name==='string' ? data.name.normalize('NFKC').trim().replace(/\s+/g,' ') : '';
    const nameKey=name.toLocaleLowerCase('id-ID');
    const groupId=Number(id);
    try {
      if(!id){
        if(!text(name,80) || !text(data.key,250))fail(400,'Nama grup wajib 1–80 karakter.');
        await sql(db,'INSERT INTO catalog_groups(name,name_key,request_key) VALUES (?,?,?) ON CONFLICT(request_key) DO NOTHING',name,nameKey,data.key).run();
        const group=await sql(db,'SELECT id,name,version FROM catalog_groups WHERE request_key=?',data.key).first();
        if(group.name!==name)fail(409,'Permintaan grup ini sudah dipakai.');
        return group;
      }
      if(!Number.isSafeInteger(groupId) || groupId<1 || !Number.isSafeInteger(data.expectedVersion) || data.expectedVersion<0 ||
        !['rename','delete'].includes(data.mode) || (data.mode==='rename' && !text(name,80)))fail(400,'Perubahan grup tidak valid.');
      if(data.mode==='delete'){
        const [,result]=await db.batch([
          sql(db,`UPDATE categories SET group_id=NULL,version=version+1 WHERE group_id=?
            AND EXISTS (SELECT 1 FROM catalog_groups WHERE id=? AND version=?)`,groupId,groupId,data.expectedVersion),
          sql(db,'DELETE FROM catalog_groups WHERE id=? AND version=?',groupId,data.expectedVersion),
        ]);
        if(!result.meta.changes)fail(409,'Grup berubah atau sudah dihapus.');
        return {id:groupId,deleted:true};
      }
      const result=await sql(db,'UPDATE catalog_groups SET name=?, name_key=?, version=version+1 WHERE id=? AND version=?',name,nameKey,groupId,data.expectedVersion).run();
      if(!result.meta.changes)fail(409,'Grup berubah atau sudah dihapus.');
      return sql(db,'SELECT id,name,version FROM catalog_groups WHERE id=?',groupId).first();
    } catch(error){
      if(String(error).includes('UNIQUE'))fail(409,'Nama grup katalog sudah ada.');
      throw error;
    }
  }
  if (resource === 'categories' && method === 'POST' && !id) {
    const data = await bodyOf(request);
    const name = typeof data.name === 'string' ? data.name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleUpperCase('id-ID') : '';
    if (!text(name, 80) || !text(data.key, 250)) fail(400, 'Nama katalog wajib 1–80 karakter.');
    const previous = await sql(db, 'SELECT * FROM categories WHERE request_key=?', data.key).first();
    if (previous) {
      if (previous.deleted) fail(409, 'Katalog dari permintaan ini sudah dihapus. Mulai penambahan baru.');
      if (previous.name !== name) fail(409, 'Permintaan katalog ini sudah dipakai. Mulai penambahan baru.');
      return previous;
    }
    const groupId=data.groupId ?? null;
    if(groupId!==null && (!Number.isSafeInteger(groupId) || groupId<1))fail(400,'Grup katalog tidak valid.');
    try {
      const inserted=await sql(db,`INSERT INTO categories(name,request_key,group_id)
        SELECT ?,?,? WHERE ? IS NULL OR EXISTS (SELECT 1 FROM catalog_groups WHERE id=?)`,name,data.key,groupId,groupId,groupId).run();
      if(!inserted.meta.changes)fail(409,'Grup katalog sudah tidak tersedia.');
    }
    catch (error) {
      const retry = await sql(db, 'SELECT * FROM categories WHERE request_key=?', data.key).first();
      if (retry && retry.name === name) return retry;
      if (String(error).includes('UNIQUE')) fail(409, 'Nama katalog sudah ada. Pilih nama lain.');
      throw error;
    }
    return sql(db, 'SELECT * FROM categories WHERE request_key=?', data.key).first();
  }
  if (resource === 'categories' && method === 'POST' && id && !sub) {
    const data = await bodyOf(request);
    const categoryId = Number(id);
    if (!Number.isSafeInteger(categoryId) || categoryId < 1 || !['rename','delete','group'].includes(data.mode) || !Number.isSafeInteger(data.expectedVersion) || data.expectedVersion < 0) fail(400, 'Perubahan katalog tidak valid.');
    const current = await sql(db, 'SELECT * FROM categories WHERE id=?', categoryId).first();
    if (!current) fail(404, 'Katalog tidak ditemukan.');
    if (current.deleted) {
      if (data.mode === 'delete') return current;
      fail(404, 'Katalog sudah dihapus.');
    }
    const name = typeof data.name === 'string' ? data.name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleUpperCase('id-ID') : '';
    if (data.mode === 'rename' && !text(name,80)) fail(400, 'Nama katalog wajib 1–80 karakter.');
    if (current.version !== data.expectedVersion) {
      if (data.mode === 'rename' && current.name === name) return current;
      fail(409, 'Katalog berubah. Periksa detail terbaru.');
    }
    if(data.mode==='group'){
      const groupId=data.groupId;
      if(groupId!==null && (!Number.isSafeInteger(groupId) || groupId<1))fail(400,'Grup katalog tidak valid.');
      const result=await sql(db,`UPDATE categories SET group_id=?,version=version+1 WHERE id=? AND deleted=0 AND version=?
        AND (? IS NULL OR EXISTS (SELECT 1 FROM catalog_groups WHERE id=?))`,groupId,categoryId,current.version,groupId,groupId).run();
      if(!result.meta.changes)fail(409,'Katalog atau grup berubah. Periksa detail terbaru.');
      return sql(db,'SELECT * FROM categories WHERE id=?',categoryId).first();
    }
    if (data.mode === 'delete' && await sql(db,"SELECT o.id FROM orders o JOIN variants v ON v.id=o.variant_id WHERE v.category_id=? AND o.delivery_mode='auto' AND o.status NOT IN ('completed','cancelled','refunded')",categoryId).first()) fail(409,'Katalog memiliki order otomatis aktif.');
    let result;
    try {
      result = data.mode === 'delete'
        ? await sql(db, 'UPDATE categories SET deleted=1,version=version+1 WHERE id=? AND deleted=0 AND version=?', categoryId, current.version).run()
        : await sql(db, 'UPDATE categories SET name=?,version=version+1 WHERE id=? AND deleted=0 AND version=?', name, categoryId, current.version).run();
    } catch (error) {
      if (String(error).includes('UNIQUE')) fail(409, 'Nama katalog sudah ada. Pilih nama lain.');
      throw error;
    }
    if (!result.meta.changes) fail(409, 'Katalog berubah. Periksa detail terbaru.');
    return sql(db, 'SELECT * FROM categories WHERE id=?', categoryId).first();
  }
  if (resource === 'customers' && id) {
    if (method === 'GET' && !sub) return customer(db,id);
    if (method === 'GET' && sub === 'orders') {
      const offset=Number(url.searchParams.get('offset') || 0);
      if (!isBuyer(id) || !Number.isSafeInteger(offset) || offset<0) fail(400,'Permintaan pesanan tidak valid.');
      const {results}=await sql(db,'SELECT id,product,variant,status,delivery_mode,giveaway_id FROM orders WHERE buyer=? ORDER BY created_at DESC,id DESC LIMIT 11 OFFSET ?',id,offset).all();
      return {items:results.slice(0,10),hasNext:results.length>10};
    }
    if (method === 'PUT' && sub === 'session') {
      const state = await bodyOf(request,524288);
      if (!state || typeof state !== 'object' || Array.isArray(state) || JSON.stringify(state).length > 524288) fail(400, 'Sesi tidak valid.');
      if(!isBuyer(id))fail(400,'Identitas buyer tidak valid.');
      const conversation=`C${(await hash(id)).slice(0,16).toUpperCase()}`;
      await sql(db,'INSERT INTO customers(buyer,conversation_id,session) VALUES (?,?,?) ON CONFLICT(buyer) DO UPDATE SET session=excluded.session',id,conversation,JSON.stringify(state)).run();
      return { ok: true };
    }
  }
  if (resource === 'variants' && method === 'POST') {
    const v = await bodyOf(request);
    if (!text(v.id, 64) || !/^[a-z0-9-]+$/.test(v.id)) fail(400, 'Kode varian tidak valid.');
    const current = await sql(db, 'SELECT * FROM variants WHERE id=?', v.id).first();
    if (v.mode !== 'add' && !current) fail(404, 'Varian tidak ditemukan.');
    if (current && !await sql(db, 'SELECT id FROM categories WHERE id=? AND deleted=0', current.category_id).first()) fail(404, 'Katalog sudah dihapus.');
    if (v.expectedVersion !== undefined && (!Number.isSafeInteger(v.expectedVersion) || v.expectedVersion !== current?.version)) fail(409, 'Varian berubah. Buka detail terbaru.');
    const update = async (fields, ...values) => {
      const result = await sql(db, `UPDATE variants SET ${fields},version=version+1 WHERE id=? AND version=?`, ...values, v.id, current.version).run();
      if (!result.meta.changes) fail(409, 'Varian berubah. Buka detail terbaru.');
    };
    if (v.mode === 'delivery') {
      if (!['manual','auto'].includes(v.deliveryMode)) fail(400,'Mode penyerahan tidak valid.');
      if (current.supplier_id) fail(409,'Lepaskan supplier sebelum mengubah penyerahan.');
      await update('delivery_mode=?',v.deliveryMode);
    } else if (v.mode === 'price') {
      if (current.supplier_markup!=null) fail(409,'Harga jual dihitung dari supplier. Gunakan Ubah keuntungan.');
      if (!Number.isSafeInteger(v.price) || v.price < 1 || v.price > 9999999999) fail(400, 'Harga tidak valid.');
      await update('price=?', v.price);
    } else if (v.mode === 'ready') {
      if (current.delivery_mode === 'auto') fail(409,'Mode otomatis memakai jumlah stok, bukan Ready/Kosong.');
      if (typeof v.ready !== 'boolean') fail(400, 'Status ready tidak valid.');
      if (v.ready && current.archived) fail(409, 'Varian lama tidak tersedia. Tambahkan varian baru.');
      await update('ready=?', Number(v.ready));
    } else if (v.mode === 'delivery_template') {
      if(!current.supplier_id)fail(409,'Pesan Penyerahan hanya untuk varian supplier.');
      try {validateDeliveryTemplate(v.value);}catch(error){fail(400,error.message);}
      await update('delivery_template=?',v.value);
    } else if (v.mode === 'name' || v.mode === 'terms') {
      if (!text(v.value, v.mode === 'name' ? 120 : 2000)) fail(400, 'Nilai tidak valid.');
      await update(`${v.mode}=?`, v.value);
    } else if (v.mode === 'delete') {
      if (await sql(db,"SELECT id FROM orders WHERE variant_id=? AND delivery_mode='auto' AND status NOT IN ('completed','cancelled','refunded')",v.id).first()) fail(409,'Masih ada order otomatis aktif.');
      const result = await sql(db, 'DELETE FROM variants WHERE id=? AND version=?', v.id, current.version).run();
      if (!result.meta.changes) fail(409, 'Varian berubah. Buka detail terbaru.');
      return { id: current.id, category_id: current.category_id, deleted: true };
    } else if (v.mode === 'add' || v.mode === 'edit') {
      if (!Number.isSafeInteger(v.categoryId) || v.categoryId < 1 || !text(v.name, 120) || !text(v.terms, 2000) || !Number.isSafeInteger(v.price) || v.price < 1 || v.price > 9999999999) fail(400, 'Detail varian tidak valid.');
      if (!await sql(db, 'SELECT id FROM categories WHERE id=? AND deleted=0', v.categoryId).first()) fail(400, 'Katalog tidak ditemukan.');
      if (v.mode === 'add') await sql(db, 'INSERT INTO variants(id,category_id,name,price,terms) VALUES (?,?,?,?,?) ON CONFLICT(id) DO NOTHING', v.id, v.categoryId, v.name, v.price, v.terms).run();
      else await update('category_id=?,name=?,price=?,terms=?', v.categoryId, v.name, v.price, v.terms);
    } else fail(400, 'Operasi varian tidak valid.');
    const result = await sql(db, 'SELECT * FROM variants WHERE id=?', v.id).first();
    if (!result) fail(404, 'Varian tidak ditemukan.');
    return result;
  }
  if (resource === 'orders') {
    if (method === 'POST' && !id) {
      const data = await bodyOf(request);
      if (!isBuyer(data.buyer) || !data.buyer.startsWith('tg:') || !text(data.key, 250) || !text(data.variantId, 64) || !Number.isSafeInteger(data.quantity) || data.quantity < 1 || data.quantity > 100 || !text(data.qrisVersion, 64) || !Number.isSafeInteger(data.expectedPrice) || !text(data.expectedTerms)) fail(400, 'Data order tidak valid.');
      await customer(db, data.buyer);
      const previous = await sql(db, 'SELECT * FROM orders WHERE request_key=?', data.key).first();
      if (previous) {
        if (previous.buyer !== data.buyer) fail(409, 'Kunci order sudah dipakai.');
        return previous;
      }
      const orderId = `MZ-${(await hash(data.key)).slice(0, 16).toUpperCase()}`;
      const quote=data.supplierQuote;
      try {
        await sql(db, `INSERT INTO orders(id,request_key,buyer,variant_id,product,variant,terms,unit_price,quantity,total,status,qris_version,delivery_mode,payment_method,supplier_id,supplier_sku,supplier_cost,supplier_state,supplier_unit_cost)
          SELECT ?,?,?,v.id,c.name,v.name,v.terms,CASE WHEN v.supplier_markup IS NULL THEN v.price ELSE ? END,?,
          CASE WHEN v.supplier_markup IS NULL THEN v.price * ? ELSE ? END,'awaiting_payment',?,v.delivery_mode,CASE WHEN (SELECT enabled FROM payment_settings WHERE id=1)=1 THEN 'autogopay' ELSE 'manual' END,
          v.supplier_id,v.supplier_sku,?,CASE WHEN v.supplier_id IS NOT NULL THEN 'reserved' END,?
          FROM variants v JOIN categories c ON c.id=v.category_id WHERE v.id=? AND c.deleted=0 AND (v.delivery_mode='auto' OR v.ready=1) AND v.archived=0 AND v.price=? AND v.terms=? AND (? IS NULL OR v.delivery_mode=?)
          AND v.supplier_id IS ?
          AND (v.supplier_id IS NULL OR (
            v.supplier_sku=? AND ?>=0 AND v.supplier_markup IS ?
            AND (v.supplier_markup IS NULL AND ? <= v.supplier_max_cost * ?
              OR v.supplier_markup IS NOT NULL AND ? > 0 AND ? = ? + v.supplier_markup * ?)
            AND EXISTS(SELECT 1 FROM supplier_profiles WHERE id=v.supplier_id AND revision=?)
            AND ? >= ? + COALESCE((SELECT SUM(supplier_cost) FROM orders WHERE supplier_id=v.supplier_id
              AND supplier_state IN ('reserved','sending','checking','uncertain') AND status NOT IN ('cancelled','completed','refunded')),0)
          ))`,
        orderId,data.key,data.buyer,quote?.unit ?? null,data.quantity,data.quantity,data.expectedTotal ?? null,data.qrisVersion,quote?.cost ?? null,quote?.costUnit ?? null,
        data.variantId, data.expectedPrice, data.expectedTerms, data.expectedDeliveryMode || null, data.expectedDeliveryMode || null,
        quote?.id ?? null,quote?.sku ?? null,quote?.cost ?? null,quote?.markup ?? null,quote?.cost ?? null,data.quantity,
        data.expectedTotal ?? null,data.expectedTotal ?? null,quote?.cost ?? null,data.quantity,quote?.revision ?? null,quote?.balance ?? null,quote?.cost ?? null).run();
      } catch (error) {
        const retry = await sql(db, 'SELECT * FROM orders WHERE request_key=?', data.key).first();
        if (retry) return retry;
        if (String(error).includes('STOCK_UNAVAILABLE')) fail(409,'Stok tidak mencukupi. Pilih jumlah lebih kecil.');
        if (String(error).includes('UNIQUE')) fail(409, 'Masih ada order aktif. Gunakan /pesanan atau /batal.');
        throw error;
      }
      const result = await sql(db, 'SELECT * FROM orders WHERE id=?', orderId).first();
      if (!result && quote) fail(409,'Varian sementara belum bisa dipesan. Coba lagi nanti atau pilih varian lain.','SUPPLIER_UNAVAILABLE');
      if (!result) fail(409, 'Varian, harga, atau deskripsi berubah. Buka /menu dan periksa ulang.');
      return result;
    }
    if (method === 'GET' && !id) return { orders: (await db.prepare("SELECT * FROM orders WHERE status NOT IN ('completed','cancelled','refunded') ORDER BY created_at LIMIT 100").all()).results };
    const order = await sql(db, 'SELECT * FROM orders WHERE id=?', id).first();
    if (!order) fail(404, 'Order tidak ditemukan.');
    if (method === 'GET' && !sub) return order;
    if (method === 'POST' && sub === 'actions') {
      if(!order.buyer.startsWith('tg:'))fail(403,'Riwayat WhatsApp hanya dapat dibaca.');
      const data = await bodyOf(request);
      if (!text(data.key, 250) || !text(data.actor, 100) || (data.reason !== undefined && (typeof data.reason !== 'string' || data.reason.length > 2000))) fail(400, 'Tindakan tidak valid.');
      const previous = await sql(db, 'SELECT * FROM order_actions WHERE action_key=?', data.key).first();
      if (previous) {
        if (previous.order_id !== id || previous.action !== data.action || previous.actor !== data.actor) fail(409, 'Kunci tindakan sudah dipakai.');
        return order;
      }
      const admin = data.actor === 'admin';
      if (!admin && data.actor !== order.buyer) fail(403, 'Bukan pemilik order.');
      if (data.expectedVersion !== undefined && (!Number.isSafeInteger(data.expectedVersion) || data.expectedVersion !== order.version)) fail(409, 'Order berubah. Buka detail terbaru.');
      const expiry = data.action === 'expire_payment';
      const cancelGift = Boolean(order.giveaway_id) && data.action === 'cancel';
      if (order.giveaway_id && ['refund','accept_refund','refund_complete'].includes(data.action)) fail(409,'Pesanan Giveaway tidak memiliki pembayaran untuk dikembalikan.');
      const autoPaymentCancellation = order.payment_method === 'autogopay' && order.status === 'awaiting_payment' && (data.action === 'cancel' || expiry);
      if (order.payment_method === 'autogopay' && !autoPaymentCancellation && ['done','submit_proof','proof_sent','reject_proof','approve','cancel','request_cancel'].includes(data.action)) fail(409, 'Pesanan AutoGoPay harus diverifikasi atau dibatalkan melalui provider.');
      const transitions = {
        done: { from: ['awaiting_payment'], to: 'awaiting_proof', admin: false },
        submit_proof: { from: ['awaiting_proof'], to: 'review', admin: false, extra: ",proof_relay='pending',cancel_requested=0" },
        proof_sent: { from: ['review'], to: 'review', admin: false, extra: ",proof_relay='sent',cancel_requested=0" },
        reject_proof: { from: ['review'], to: 'awaiting_proof', admin: true, extra: ",proof_relay='none',cancel_requested=0" },
        approve: { from: ['review'], to: 'processing', admin: true },
        complete: { from: ['processing'], to: 'completed', admin: true },
        refund: { from: ['processing'], to: 'refund_pending', admin: true, extra: ',refund_accepted=0,cancel_requested=0' },
        accept_refund: { from: ['refund_pending'], to: 'refund_pending', buyer: true, extra: ',refund_accepted=1' },
        refund_complete: { from: ['refund_pending'], to: 'refunded', admin: true },
        cancel: { from: cancelGift ? ['processing'] : ['awaiting_payment','awaiting_proof','review'], to: 'cancelled', admin:cancelGift || admin, extra: ',cancel_requested=0' },
        expire_payment: { from: order.payment_method==='autogopay' ? ['awaiting_payment'] : ['awaiting_payment','awaiting_proof'], to:'cancelled',admin:true,extra:',cancel_requested=0' },
        request_cancel: { from: ['awaiting_proof','review'], to: 'cancelled', admin: false, extra: ',cancel_requested=0' },
        clear_cancel: { from: ['awaiting_proof','review','processing'], to: order.status, admin: true, extra: ',cancel_requested=0' },
      };
      const t = transitions[data.action];
      if (!t || (t.admin && !admin) || (t.buyer && admin)) fail(403, 'Tindakan tidak diizinkan.');
      if (!t.from.includes(order.status)) fail(409, 'Status order tidak sesuai untuk tindakan ini.');
      if (data.action === 'accept_refund' && order.refund_accepted) fail(409, 'Refund sudah disetujui buyer.');
      if (data.action === 'refund_complete' && !order.refund_accepted) fail(409, 'Tunggu persetujuan refund dari buyer sebelum mengembalikan uang.');
      if (data.action === 'approve' && order.cancel_requested) fail(409, 'Selesaikan permintaan pembatalan terlebih dahulu.');
      if (['complete','refund'].includes(data.action) && order.supplier_id && order.supplier_state!=='attention') {
        fail(409,'Periksa hasil supplier dan pengiriman sebelum menyelesaikan pesanan atau menawarkan refund.');
      }
      if (['reject_proof','refund'].includes(data.action) || (admin && data.action === 'cancel')) {
        if (!text(data.reason)) fail(400, 'Alasan wajib diisi.');
      }
      const blockingPayments=expiry ? ` AND NOT (state IN ('pending','cancel','expire') OR (${unpublishedAutoQr}))` : '';
      const guard = cancelGift ? ' AND NOT EXISTS(SELECT 1 FROM deliveries WHERE order_id=orders.id AND started=1)' :
        autoPaymentCancellation ? ` AND NOT EXISTS(SELECT 1 FROM autogopay_payments WHERE order_id=orders.id${blockingPayments})` :
        data.action === 'approve' ? ' AND cancel_requested=0' : '';
      const result = await db.batch([
        sql(db, `UPDATE orders SET status=?,last_action_key=?,updated_at=CURRENT_TIMESTAMP,version=version+1${t.extra || ''} WHERE id=? AND version=? AND status=?${guard}${expiry ? ' AND '+paymentDue : ''}`, t.to, data.key, id, order.version, order.status),
        ...(autoPaymentCancellation && expiry ? [sql(db,`UPDATE autogopay_payments SET state='cancel' WHERE order_id=? AND ${unpublishedAutoQr} AND EXISTS(SELECT 1 FROM orders WHERE id=? AND last_action_key=? AND status='cancelled')`,id,id,data.key)] : []),
        sql(db, 'INSERT INTO order_actions(action_key,order_id,action,actor,reason) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM orders WHERE id=? AND last_action_key=?)', data.key, id, data.action, data.actor, data.reason || '', id, data.key),
      ]);
      if (!result[0].meta.changes) {
        if (cancelGift && await sql(db,'SELECT 1 FROM deliveries WHERE order_id=? AND started=1',id).first()) fail(409,'Pengiriman Giveaway sudah dimulai. Periksa chat penerima sebelum mengambil tindakan.','API_GIVEAWAY_DELIVERY_STARTED');
        fail(409, 'Order sudah berubah. Periksa ulang.');
      }
      return sql(db, 'SELECT * FROM orders WHERE id=?', id).first();
    }
  }
  if (resource === 'messages') {
    if (method === 'GET') {
      const result = await sql(db, 'SELECT * FROM messages WHERE jid=? AND wa_id=?', url.searchParams.get('jid'), id).first();
      if (!result) fail(404, 'Referensi pesan tidak ditemukan. Buka /admin → Pesanan.');
      return result;
    }
    if (method === 'POST') {
      const m = await bodyOf(request);
      if (!isBuyer(m.buyer) || !isBuyer(m.jid) || !text(m.waId, 200) || !['buyer','admin'].includes(m.role)) fail(400, 'Referensi pesan tidak valid.');
      const kind = m.kind || 'relay';
      if (!['relay','menu','card'].includes(kind) || (kind === 'menu' && !text(m.menuToken,100))) fail(400, 'Jenis referensi tidak valid.');
      await customer(db, m.buyer);
      if (m.orderId) {
        const owner = await sql(db, 'SELECT buyer FROM orders WHERE id=?', m.orderId).first();
        if (!owner || owner.buyer !== m.buyer) fail(400, 'Order tidak sesuai buyer.');
      }
      await sql(db, 'INSERT OR IGNORE INTO messages(jid,wa_id,buyer,order_id,role,kind,menu_token) VALUES (?,?,?,?,?,?,?)', m.jid, m.waId, m.buyer, m.orderId || null, m.role, kind, m.menuToken || null).run();
      return { ok: true };
    }
  }
  fail(404, 'Endpoint tidak ditemukan.');
}
