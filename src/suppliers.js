import { randomBytes } from 'node:crypto';
import { encryptStock, decryptStock } from './inventory.js';
import { field, moneyValue, profileFrom, supplierFault, supplierRequest } from './supplier-profile.js';
import { renderMessage } from './ui.js';

export const heldSupplierOrders = "supplier_state IN ('reserved','sending','checking','uncertain') AND status NOT IN ('cancelled','completed','refunded')";

const unavailable = () => supplierFault('SUPPLIER_UNAVAILABLE','Varian sementara belum bisa dipesan. Coba lagi nanti atau pilih varian lain.');

export class Suppliers {
  constructor(db,key,call=supplierRequest) {
    this.db=db; this.key=key; this.call=call;
  }

  sql(query,...args) { return this.db.prepare(query).bind(...args); }
  async list() { return (await this.sql('SELECT id,name FROM supplier_profiles ORDER BY name,id').all()).results; }
  async get(id) { return this.sql('SELECT * FROM supplier_profiles WHERE id=?',id).first(); }
  decode(row) { return JSON.parse(decryptStock(row.payload,this.key)); }

  async save(id,input,previousRevision) {
    if (input.length>10000) throw supplierFault('SUPPLIER_CONFIG','Konfigurasi maksimal 10.000 karakter.');
    const profile=profileFrom(input);
    const payload=encryptStock(JSON.stringify(profile),this.key);
    if (previousRevision===undefined) {
      await this.sql('INSERT OR IGNORE INTO supplier_profiles(id,name,payload) VALUES (?,?,?)',id,profile.name,payload).run();
    } else {
      const result=await this.sql(`UPDATE supplier_profiles SET name=?,payload=?,revision=revision+1 WHERE id=? AND revision=?
        AND NOT EXISTS (SELECT 1 FROM orders WHERE supplier_id=? AND status NOT IN ('cancelled','completed','refunded') AND supplier_state!='attention')`,profile.name,payload,id,previousRevision,id).run();
      if (!result.meta.changes) throw supplierFault('SUPPLIER_CONFIG','Profil berubah atau masih memiliki pesanan aktif.');
    }
  }

  async viewBalance(id) {
    const row=await this.get(id);
    const balance=await this.readBalance(this.decode(row));
    const {reserved}=await this.sql(`SELECT COALESCE(SUM(supplier_cost),0) AS reserved FROM orders WHERE supplier_id=? AND ${heldSupplierOrders}`,id).first();
    return {balance,reserved,available:Math.max(0,balance-reserved)};
  }

  async readBalance(profile) {
    return moneyValue(field(await this.call(profile,profile.balance),profile.balance.amount));
  }

  async catalog(profile) {
    const step=profile.catalog;
    const rows=field(await this.call(profile,step),step.items);
    if (!Array.isArray(rows)) throw supplierFault('SUPPLIER_RESPONSE','Daftar produk supplier tidak valid.');
    return rows.map(row=>{
      const sku=field(row,step.sku);
      if ((typeof sku!=='string' && !Number.isSafeInteger(sku)) || !String(sku).length) return null;
      const name=step.name ? field(row,step.name) : sku;
      return {sku:String(sku),name:String(name ?? sku).replace(/[\r\n]/g,' ').slice(0,90),row};
    }).filter(Boolean);
  }

  async quote({supplier_id:id,supplier_sku:sku,supplier_max_cost:cap},quantity,maxTotal=cap*quantity) {
    const entry=await this.get(id);
    if (!entry) throw unavailable();
    try {
      const profile=this.decode(entry);
      const [items,balance]=await Promise.all([this.catalog(profile),this.readBalance(profile)]);
      const matches=items.filter(item=>item.sku===sku);
      if (matches.length!==1) throw unavailable();
      const step=profile.catalog;
      const {row}=matches[0];
      const unit=moneyValue(field(row,step.price));
      const unitFee=step.unitFee ? moneyValue(field(row,step.unitFee)) : 0;
      const cost=(unit+unitFee)*quantity+(profile.orderFee ?? 0);
      if (moneyValue(field(row,step.stock))<quantity || !Number.isSafeInteger(cost) || cost>maxTotal || balance<cost) throw unavailable();
      return {id,sku,cost,balance,revision:entry.revision};
    } catch { throw unavailable(); }
  }

  async link(variantId,version,supplierId,sku,cap) {
    if (supplierId) {
      if (typeof sku!=='string' || !sku || sku.length>200 || !Number.isSafeInteger(cap) || cap<1 || cap>9999999999) {
        throw supplierFault('SUPPLIER_CONFIG','Isi SKU dan batas modal per unit dalam rupiah.');
      }
      const profile=await this.get(supplierId);
      if (!profile || !(await this.catalog(this.decode(profile))).some(item=>item.sku===sku)) {
        throw supplierFault('SUPPLIER_CONFIG','SKU tidak ditemukan di katalog supplier.');
      }
    }
    const result=await this.sql(`UPDATE variants SET supplier_id=?,supplier_sku=?,supplier_max_cost=?,ready=?,version=version+1
      WHERE id=? AND version=? AND archived=0 AND delivery_mode='manual'`,supplierId,sku,cap,supplierId ? 1 : 0,variantId,version).run();
    if (!result.meta.changes) throw supplierFault('SUPPLIER_CONFIG','Varian berubah atau masih memakai stok otomatis lokal.');
  }

  async prepare(order,notify) {
    const row=await this.get(order.supplier_id);
    const profile=this.decode(row);
    const params={sku:order.supplier_sku,quantity:order.quantity,reference:order.id,providerId:order.supplier_ref || ''};
    let step=profile.status;
    if (order.supplier_state==='reserved') {
      let quote;
      try {
        quote=await this.quote(order,order.quantity,order.supplier_cost);
      } catch {
        await this.markAttention(order,notify,'Saldo, stok, atau modal supplier tidak bisa dikonfirmasi setelah pembayaran.',true);
        return;
      }
      const claim=await this.sql(`UPDATE orders SET supplier_state='sending',supplier_checked_at=CURRENT_TIMESTAMP,version=version+1
          WHERE id=? AND status='processing' AND supplier_state='reserved'
          AND EXISTS (SELECT 1 FROM supplier_profiles WHERE id=? AND revision=?)
          AND NOT EXISTS (SELECT 1 FROM orders WHERE supplier_id=? AND supplier_state='sending')
          AND ? >= ? + (SELECT COALESCE(SUM(supplier_cost),0) FROM orders WHERE supplier_id=?
            AND supplier_state IN ('checking','uncertain') AND status='processing')`,
      order.id,order.supplier_id,quote.revision,order.supplier_id,quote.balance,quote.cost,order.supplier_id).run();
      if (!claim.meta.changes) {
        await this.markAttention(order,notify,'Ada transaksi supplier yang masih diperiksa. Bot akan mencoba memproses pesanan ini lagi.',false);
        return;
      }
      step=profile.purchase;
    } else if (order.supplier_state==='attention') {
      await this.markAttention(order,notify,'Pesanan supplier perlu ditangani. Periksa status supplier sebelum menawarkan refund.',false);
      return;
    } else {
      const poll=await this.sql(`UPDATE orders SET supplier_checked_at=CURRENT_TIMESTAMP WHERE id=? AND status='processing'
        AND supplier_state IN ('sending','checking','uncertain') AND supplier_checked_at<=datetime('now','-50 seconds')`,order.id).run();
      if (!poll.meta.changes) return;
    }

    try {
      const data=await this.call(profile,step,params);
      const upstream=String(field(data,step.state));
      const reference=step.id ? field(data,step.id) : null;
      const ref=reference===undefined || reference===null ? null : String(reference).slice(0,200);
      if (upstream===step.success) {
        const raw=field(data,step.delivery);
        const goods=Array.isArray(raw) && raw.every(item=>typeof item==='string') ? raw.join('\n\n') : raw;
        if (typeof goods!=='string' || !goods.trim() || goods.length>3400) throw unavailable();
        await this.deliver(order,goods,ref);
      } else if (upstream===step.failed) {
        await this.sql(`UPDATE orders SET supplier_state='attention',supplier_ref=COALESCE(?,supplier_ref),version=version+1
          WHERE id=? AND status='processing' AND supplier_state IN ('sending','checking','uncertain')`,ref,order.id).run();
        await this.markAttention(order,notify,'Supplier mengembalikan status gagal. Periksa detail sebelum menawarkan refund.',false);
      } else if (upstream===step.pending) {
        await this.sql(`UPDATE orders SET supplier_state='checking',supplier_ref=COALESCE(?,supplier_ref)
          WHERE id=? AND status='processing' AND supplier_state IN ('sending','checking','uncertain')`,ref,order.id).run();
      } else throw unavailable();
    } catch {
      await this.sql(`UPDATE orders SET supplier_state='uncertain' WHERE id=? AND status='processing'
        AND supplier_state IN ('sending','checking','uncertain')`,order.id).run();
      await this.markAttention(order,notify,'Hasil order supplier belum pasti. Bot akan cek status memakai ID pesanan. Jangan order ulang sebelum status jelas.',false);
    }
  }

  async markAttention(order,notify,message,release) {
    if (release) await this.sql(`UPDATE orders SET supplier_state='attention',version=version+1
      WHERE id=? AND status='processing' AND supplier_state='reserved'`,order.id).run();
    await notify(order,message);
  }

  async deliver(order,goods,ref) {
    const payload=encryptStock(renderMessage('MAZY STORE · BARANG',[
      `ID Pesanan: ${order.id}\nProduk: ${order.product}\nVarian: ${order.variant}`,
    ])+'\n\n'+goods,this.key);
    const waId=randomBytes(16).toString('hex');
    await this.db.batch([
      this.sql(`INSERT OR IGNORE INTO deliveries(order_id,part,wa_id,payload)
        SELECT id,0,?,? FROM orders WHERE id=? AND status='processing' AND supplier_state IN ('sending','checking','uncertain')`,waId,payload,order.id),
      this.sql(`UPDATE orders SET supplier_state='delivered',supplier_ref=COALESCE(?,supplier_ref),version=version+1
        WHERE id=? AND status='processing' AND supplier_state IN ('sending','checking','uncertain')
        AND EXISTS (SELECT 1 FROM deliveries WHERE order_id=? AND part=0)`,ref,order.id,order.id),
    ]);
  }
}
