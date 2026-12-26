import { deliveryPayload } from './delivery-message.js';
import { randomBytes } from 'node:crypto';
import { encryptStock, decryptStock } from './inventory.js';
import { field, moneyValue, profileFrom, supplierFault, supplierRequest } from './supplier-profile.js';
import { renderMessage } from './ui.js';

export const heldSupplierOrders = "supplier_state IN ('reserved','sending','checking','uncertain') AND status='processing'";

const unavailable = () => supplierFault('SUPPLIER_UNAVAILABLE','Varian sementara belum bisa dipesan. Coba lagi nanti atau pilih varian lain.');

export class Suppliers {
  constructor(db,key,call=supplierRequest) {
    this.db=db; this.key=key; this.call=call;
  }

  sql(query,...args) { return this.db.prepare(query).bind(...args); }
  async list() { return (await this.sql('SELECT id,name FROM supplier_profiles ORDER BY name,id').all()).results; }
  async get(id) { return this.sql('SELECT * FROM supplier_profiles WHERE id=?',id).first(); }
  decode(row) { return JSON.parse(decryptStock(row.payload,this.key)); }

  async quantityLimit(id) {
    const row=await this.get(id);
    return row ? this.decode(row).maxQuantity ?? 100 : 0;
  }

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

  async remove(id,revision) {
    const result=await this.sql(`DELETE FROM supplier_profiles WHERE id=? AND revision=?
      AND NOT EXISTS (SELECT 1 FROM variants WHERE supplier_id=?)
      AND NOT EXISTS (SELECT 1 FROM orders WHERE supplier_id=?)`,id,revision,id,id).run();
    if(!result.meta.changes)throw supplierFault('SUPPLIER_CONFIG','Supplier tidak dapat dihapus karena masih terhubung ke varian, memiliki riwayat pesanan, atau sudah berubah.');
  }

  async viewBalance(id) {
    const row=await this.get(id);
    const balance=await this.readBalance(this.decode(row));
    const {reserved}=await this.sql(`SELECT COALESCE(SUM(supplier_cost),0) AS reserved FROM orders WHERE supplier_id=? AND ${heldSupplierOrders}`,id).first();
    return {balance,reserved,available:Math.max(0,balance-reserved)};
  }

  async testProfile(profile,withSamples=false) {
    const [balance,items]=await Promise.all([this.readBalance(profile),this.catalog(profile)]);
    const result={balance,count:items.length};
    if(withSamples)result.samples=items.slice(0,3).map(({name,row})=>({
      name,price:this.unitPrice(row,profile.catalog,1),stock:moneyValue(field(row,profile.catalog.stock)),
    }));
    return result;
  }

  async run(profile,step,params={}) {
    const values={...params};
    try {
      for (const request of [...(profile.prepare ?? []),...(step.before ?? [])]) {
        const response=await this.call(profile,request,values);
        for (const [name,path] of Object.entries(request.capture)) {
          const value=field(response,path);
          if (typeof value!=='string' && typeof value!=='boolean' && !Number.isFinite(value)) {
            throw supplierFault('SUPPLIER_RESPONSE','Respons tidak memuat parameter untuk langkah berikutnya.');
          }
          values['vars.'+name]=value;
        }
      }
    } catch(error) {
      // A rejection during login or lookup does not establish whether an upstream purchase exists.
      throw supplierFault(error.code || 'SUPPLIER_NETWORK','Langkah pendahuluan supplier gagal.');
    }
    return this.call(profile,step,values);
  }

  async readBalance(profile) {
    return moneyValue(field(await this.run(profile,profile.balance),profile.balance.amount));
  }

  async catalog(profile) {
    const step=profile.catalog;
    const rows=field(await this.run(profile,step),step.items);
    if (!Array.isArray(rows)) throw supplierFault('SUPPLIER_RESPONSE','Daftar produk supplier tidak valid.');
    const list=step.children ? rows.flatMap(parent=>{
      const children=field(parent,step.children);
      if (!Array.isArray(children)) throw supplierFault('SUPPLIER_RESPONSE','Daftar varian supplier tidak valid.');
      return children.map(row=>({row,parent:step.parentName ? field(parent,step.parentName) : null}));
    }) : rows.map(row=>({row}));
    return list.map(({row,parent})=>{
      const sku=field(row,step.sku);
      if ((typeof sku!=='string' && !Number.isSafeInteger(sku)) || !String(sku).length) return null;
      const name=step.name ? field(row,step.name) : sku;
      return {sku:String(sku),name:[parent,name ?? sku].filter(Boolean).join(' · ').replace(/[\r\n]/g,' ').slice(0,90),row};
    }).filter(Boolean);
  }

  unitPrice(row,step,quantity) {
    const base=moneyValue(field(row,step.price));
    const tiers=step.tiers ? field(row,step.tiers) : undefined;
    if (tiers===undefined) return base;
    if (!Array.isArray(tiers)) throw unavailable();
    let floor=0;
    let price=base;
    for (const tier of tiers) {
      const minimum=moneyValue(field(tier,step.tierQuantity));
      if (minimum>floor && minimum<=quantity) {
        floor=minimum;
        price=moneyValue(field(tier,step.tierPrice));
      }
    }
    return price;
  }

  pricing(profile,items,sku,quantity,markup) {
    if (quantity>(profile.maxQuantity ?? 100)) {
      throw supplierFault('SUPPLIER_QUANTITY','Jumlah maksimal '+profile.maxQuantity+' unit per pesanan untuk varian ini.');
    }
    const matches=items.filter(item=>item.sku===sku);
    if (matches.length!==1) throw unavailable();
    const step=profile.catalog;
    const {row}=matches[0];
    const costUnit=this.unitPrice(row,step,quantity);
    const unitFee=step.unitFee ? moneyValue(field(row,step.unitFee)) : 0;
    const fee=profile.orderFee ?? 0;
    const cost=(costUnit+unitFee)*quantity+fee;
    const unit=costUnit+unitFee+markup;
    const total=unit*quantity+fee;
    const stock=moneyValue(field(row,step.stock));
    if (!Number.isSafeInteger(cost) || !Number.isSafeInteger(total) || unit>9999999999) throw unavailable();
    return {costUnit,cost,unit,fee,total,stock};
  }

  async previews(variants) {
    const suppliers=new Map();
    for (const variant of variants) if (variant.supplier_id && variant.supplier_markup!=null) {
      if (!suppliers.has(variant.supplier_id)) suppliers.set(variant.supplier_id,[]);
      suppliers.get(variant.supplier_id).push(variant);
    }
    const results=new Map();
    // One fresh catalog fetch per supplier for this view. Quotes are never persisted as catalog prices.
    await Promise.all([...suppliers].map(async ([id,rows])=>{
      try {
        const profile=this.decode(await this.get(id));
        const items=await this.catalog(profile);
        for (const variant of rows) {
          try { results.set(variant.id,this.pricing(profile,items,variant.supplier_sku,1,variant.supplier_markup)); }
          catch { /* A missing SKU must not display an old price. */ }
        }
      } catch { /* Keep other suppliers and local variants visible. */ }
    }));
    return results;
  }

  async preview(variant,quantity) {
    try {
      const profile=this.decode(await this.get(variant.supplier_id));
      return this.pricing(profile,await this.catalog(profile),variant.supplier_sku,quantity,variant.supplier_markup);
    } catch(error) {
      if (error.code==='SUPPLIER_QUANTITY') throw error;
      throw unavailable();
    }
  }

  async catalogOptions(id) {
    const profile=this.decode(await this.get(id));
    return (await this.catalog(profile)).map((item,index)=>{
      const name=item.name===item.sku ? 'Varian supplier '+(index+1) : item.name;
      let cost=null;
      try { cost=this.pricing(profile,[item],item.sku,1,0).cost; }
      catch { /* Keep the item visible if a supplier omits its price. */ }
      return {sku:item.sku,name,cost};
    });
  }

  async quote({supplier_id:id,supplier_sku:sku,supplier_max_cost:cap,supplier_markup:markup},quantity,maxTotal=markup==null ? cap*quantity : Infinity,checkBalance=true) {
    const entry=await this.get(id);
    if (!entry) throw unavailable();
    try {
      const profile=this.decode(entry);
      const [items,balance]=await Promise.all([this.catalog(profile),checkBalance ? this.readBalance(profile) : null]);
      const price=this.pricing(profile,items,sku,quantity,markup ?? 0);
      if (price.stock<quantity || price.cost>maxTotal || markup!=null && price.total<1) throw unavailable();
      if(checkBalance && balance<price.cost)throw supplierFault('SUPPLIER_BALANCE_LOW','Saldo supplier tidak mencukupi.');
      return {...price,id,sku,markup:markup ?? null,balance,revision:entry.revision};
    } catch(error) {
      if (['SUPPLIER_QUANTITY','SUPPLIER_BALANCE_LOW'].includes(error.code)) throw error;
      throw unavailable();
    }
  }

  async link(variantId,version,supplierId,sku,markup,expectedSupplierRevision) {
    let supplierRevision=null;
    if (supplierId) {
      if (typeof sku!=='string' || !sku || sku.length>200 || !Number.isSafeInteger(markup) || markup<0 || markup>9999999999) {
        throw supplierFault('SUPPLIER_CONFIG','Isi SKU dan untung per unit dalam rupiah.');
      }
      const profile=await this.get(supplierId);
      if(profile && expectedSupplierRevision!==undefined && profile.revision!==expectedSupplierRevision){
        throw supplierFault('SUPPLIER_CONFIG','Profil supplier berubah. Periksa katalog supplier terbaru.');
      }
      supplierRevision=profile?.revision ?? null;
      if (!profile || (await this.catalog(this.decode(profile))).filter(item=>item.sku===sku).length!==1) {
        throw supplierFault('SUPPLIER_CONFIG','SKU tidak ditemukan di katalog supplier.');
      }
    }
    const result=await this.sql(`UPDATE variants SET supplier_id=?,supplier_sku=?,supplier_markup=?,supplier_max_cost=NULL,ready=?,version=version+1
      WHERE id=? AND version=? AND archived=0 AND delivery_mode='manual'
      AND (? IS NULL OR EXISTS(SELECT 1 FROM supplier_profiles WHERE id=? AND revision=?))
    `,supplierId,sku,markup,supplierId ? 1 : 0,variantId,version,supplierId,supplierId,supplierRevision).run();
    if (!result.meta.changes) throw supplierFault('SUPPLIER_CONFIG','Varian berubah atau masih memakai stok otomatis lokal.');
  }

  async setMarkup(variantId,version,markup) {
    if (!Number.isSafeInteger(markup) || markup<0 || markup>9999999999) throw supplierFault('SUPPLIER_CONFIG','Isi untung per unit dalam rupiah.');
    const result=await this.sql(`UPDATE variants SET supplier_markup=?,supplier_max_cost=NULL,version=version+1
      WHERE id=? AND version=? AND archived=0 AND supplier_id IS NOT NULL`,markup,variantId,version).run();
    if (!result.meta.changes) throw supplierFault('SUPPLIER_CONFIG','Varian berubah. Buka detail terbaru.');
  }

  async prepare(order,notify) {
    const row=await this.get(order.supplier_id);
    const profile=this.decode(row);
    const params={sku:order.supplier_sku,quantity:order.quantity,reference:order.id,
      maxUnitPrice:order.supplier_unit_cost ?? Math.floor(order.supplier_cost/order.quantity)};
    if (/^\d+$/.test(params.sku) && Number.isSafeInteger(Number(params.sku))) params.numericSku=Number(params.sku);
    if (order.supplier_ref) params.providerId=order.supplier_ref;
    let step=profile.status;
    if (order.supplier_state==='reserved') {
      let quote;
      try {
        quote=await this.quote(order,order.quantity,order.supplier_cost);
      } catch(error) {
        if(error.code==='SUPPLIER_BALANCE_LOW'){
          await this.sql(`UPDATE orders SET supplier_state=NULL,delivery_mode='manual',version=version+1,updated_at=CURRENT_TIMESTAMP
            WHERE id=? AND status='processing' AND supplier_state='reserved'
            AND NOT EXISTS (SELECT 1 FROM deliveries WHERE order_id=orders.id)`,order.id).run();
          const current=await this.sql('SELECT * FROM orders WHERE id=?',order.id).first();
          return {manual:current?.status==='processing' && current?.supplier_state===null};
        }
        await this.markAttention(order,notify,'Stok, modal, atau saldo supplier belum dapat dipastikan setelah pembayaran.',true);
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
      // Resolve an uncertain purchase through its status endpoint and the same order reference.
    }

    let ref=null;
    try {
      const data=await this.run(profile,step,params);
      const upstream=String(field(data,step.state));
      const reference=step.id ? field(data,step.id) : null;
      if (typeof reference==='string' || Number.isSafeInteger(reference)) ref=String(reference).slice(0,200);
      if (upstream===step.success) {
        const raw=field(data,step.delivery);
        const items=Array.isArray(raw) ? raw.filter(item=>!step.skipItem || field(item,step.skipItem)!==true)
          .map(item=>step.deliveryItem ? field(item,step.deliveryItem) : item) : null;
        if (step.requireItemCount && items?.length!==order.quantity) throw unavailable();
        const goods=items?.every(item=>typeof item==='string' && item.trim()) ? items.join('\n\n') : raw;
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
    } catch(error) {
      const rejected=order.supplier_state==='reserved' && profile.purchase.rejectedStatuses?.includes(error.upstreamStatus);
      await this.sql(`UPDATE orders SET supplier_state=?,supplier_ref=COALESCE(?,supplier_ref),version=version+1 WHERE id=? AND status='processing'
        AND supplier_state IN ('sending','checking','uncertain')`,rejected?'attention':'uncertain',ref,order.id).run();
      await this.markAttention(order,notify,rejected ? 'Supplier menolak pembelian. Periksa pesanan dan saldo sebelum menawarkan refund.' :
        'Hasil order supplier belum pasti. Jangan membuat pembelian terpisah sebelum status jelas.',false);
    }
  }

  async markAttention(order,notify,message,release) {
    if (release) await this.sql(`UPDATE orders SET supplier_state='attention',version=version+1
      WHERE id=? AND status='processing' AND supplier_state='reserved'`,order.id).run();
    await notify(order,message);
  }

  async deliver(order,goods,ref) {
    const variant=await this.sql('SELECT delivery_template FROM variants WHERE id=?',order.variant_id).first();
    const payload=encryptStock(deliveryPayload(order,goods,{template:variant?.delivery_template || ''}),this.key);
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
