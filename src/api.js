import { D1Rest } from './d1.js';
import { storeRequest } from './store-service.js';
import { Suppliers } from './suppliers.js';


export class ApiError extends Error {
  constructor(status, message, code = 'API_HTTP') {
    super(message); this.name = 'ApiError'; this.status = status; this.code = code;
  }
}

export class StoreApi {
  constructor(config) { this.db = new D1Rest(config); this.suppliers=new Suppliers(this.db,config.dataKey); }
  async call(path, method = 'GET', body) {
    const idempotent = method === 'GET' || method === 'POST' && (/^\/giveaways\/[a-f0-9]{32}\/(claim|revoke)$/.test(path) ||
      typeof body?.key === 'string' && (['/orders','/categories','/stock','/giveaways'].includes(path) || /^\/orders\/[^/]+\/actions$/.test(path)));
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return await storeRequest(this.db, path, method, body); }
      catch (error) {
        if (/STOCK_ALLOCATED|AUTO_ORDER_ACTIVE|STOCK_VARIANT_UNAVAILABLE|STOCK_UNAVAILABLE/.test(error.message)) throw new ApiError(409, 'Stok atau order berubah. Periksa data terbaru.');
        if (!attempt && idempotent && (error.code === 'API_NETWORK' || error.status >= 500 || error.status === 429) && (error.retryAfter || 0) <= 60000) {
          await new Promise(resolve => setTimeout(resolve, error.retryAfter || 300));
          continue;
        }
        if (error.code?.startsWith('API_') && error.code !== 'API_SQL') throw error;
        if (error.code === 'API_SQL') throw new ApiError(error.status >= 500 ? error.status : 503, 'Query D1 gagal. Periksa status pesanan sebelum mengulang.');
        throw new ApiError(error.status || 503, error.status ? error.message : 'Layanan D1 bermasalah. Periksa status pesanan sebelum mengulang.',error.code);
      }
    }
  }
  health() { return this.db.prepare('SELECT 1 AS ok').first(); }
  catalog() { return this.call('/catalog'); }
  catalogGroup(data) { return this.call('/catalog-groups','POST',data); }
  catalogGroupAction(id,data) { return this.call('/catalog-groups/'+id,'POST',data); }
  category(data) { return this.call('/categories', 'POST', data); }
  categoryAction(id, data) { return this.call(`/categories/${id}`, 'POST', data); }
  adminSummary() { return this.call('/admin/summary'); }
  broadcastRecipients(after = '') { return this.call(`/admin/recipients?after=${encodeURIComponent(after)}`); }
  adminOrders(filter = 'all', dates = {}) { return this.call('/admin/orders?' + new URLSearchParams({filter,...dates})); }
  adminRevenue(dates) { return this.call('/admin/revenue?' + new URLSearchParams(dates)); }
  customer(buyer) { return this.call(`/customers/${encodeURIComponent(buyer)}`); }
  customerOrders(buyer,offset=0) { return this.call(`/customers/${encodeURIComponent(buyer)}/orders?offset=${offset}`); }
  giveaways() { return this.call('/giveaways'); }
  giveaway(id) { return this.call('/giveaways/'+encodeURIComponent(id)); }
  createGiveaway(data) { return this.call('/giveaways','POST',data); }
  revokeGiveaway(id) { return this.call('/giveaways/'+encodeURIComponent(id)+'/revoke','POST',{}); }
  previewGiveaway(id,buyer) { return this.call('/giveaways/'+encodeURIComponent(id)+'/preview?buyer='+encodeURIComponent(buyer)); }
  giveawayHistory(buyer) { return this.call('/giveaways/history?buyer='+encodeURIComponent(buyer)); }
  async claimGiveaway(id,buyer) {
    const result=await this.call('/giveaways/'+encodeURIComponent(id)+'/claim','POST',{buyer});
    if (result.order.delivery_mode==='auto' && result.order.status==='processing') this.onDelivery?.();
    return result.order;
  }
  session(buyer, state) { return this.call(`/customers/${encodeURIComponent(buyer)}/session`, 'PUT', state); }
  async createOrder(data,variant) {
    if (!variant?.supplier_id) return this.call('/orders','POST',data);
    const previous=await this.db.prepare('SELECT * FROM orders WHERE request_key=? AND buyer=?').bind(data.key,data.buyer).first();
    if (previous) return previous;
    const quote=await this.suppliers.quote(variant,data.quantity,undefined,false);
    if (variant.supplier_markup!=null && quote.total!==data.expectedTotal) {
      throw new ApiError(409,'Harga supplier berubah. Periksa total terbaru sebelum melanjutkan.','SUPPLIER_PRICE_CHANGED');
    }
    return this.call('/orders','POST',{...data,supplierQuote:quote});
  }
  order(id) { return this.call(`/orders/${encodeURIComponent(id)}`); }
  orders() { return this.call('/orders'); }
  async action(id, data) {
    const order = await this.call(`/orders/${encodeURIComponent(id)}/actions`, 'POST', data);
    if (data.action === 'approve' && (order.delivery_mode === 'auto' || order.supplier_id) && order.status === 'processing') this.onDelivery?.();
    return order;
  }
  variant(data) { return this.call('/variants', 'POST', data); }
  stock(variantId) { return this.call(`/stock?variantId=${encodeURIComponent(variantId)}`); }
  stockItem(id) { return this.call(`/stock/${encodeURIComponent(id)}`); }
  orderStock(id) { return this.call(`/stock?orderId=${encodeURIComponent(id)}`); }
  addStock(data) { return this.call('/stock', 'POST', data); }
  changeStock(id, data) { return this.call(`/stock/${encodeURIComponent(id)}`, 'POST', data); }
  deliveryOrders() { return this.call('/deliveries'); }
  deliveryParts(id) { return this.call(`/deliveries/${encodeURIComponent(id)}`); }
  async delivery(id, data) {
    const result = await this.call(`/deliveries/${encodeURIComponent(id)}`, 'POST', data);
    if (['sent','received','uncertain'].includes(data.mode)) this.onDelivery?.();
    return result;
  }
  map(data) { return this.call('/messages', 'POST', data); }
  message(jid, id) { return this.call(`/messages/${encodeURIComponent(id)}?jid=${encodeURIComponent(jid)}`); }
}
