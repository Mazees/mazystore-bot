import { expiryReason, paymentDue } from './payment-deadline.js';
import { renderMessage } from './ui.js';

export class PaymentExpiry {
  constructor(api, autoPayment, transport, report) {
    Object.assign(this,{api,autoPayment,transport,report});
    this.cursor = ['',''];
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const {results:orders} = await this.api.db.prepare(`
        SELECT id,buyer,payment_method,status,version,created_at FROM orders
        WHERE ${paymentDue} AND (created_at,id) > (?,?) AND buyer LIKE 'tg:%'
          AND (status='awaiting_payment' OR status='awaiting_proof' AND payment_method='manual')
          AND NOT EXISTS (SELECT 1 FROM autogopay_payments p WHERE p.order_id=orders.id AND p.state='generating')
        ORDER BY created_at,id LIMIT 20`).bind(...this.cursor).all();
      for (let offset=0; offset<orders.length; offset+=4) {
        await Promise.all(orders.slice(offset,offset+4).map(order=>this.expire(order).catch(error=>{
          if (error.status!==409) this.report({code:error.code || 'PAYMENT_EXPIRY',status:error.status || 0,orderId:order.id});
        })));
      }
      const last = orders.at(-1);
      this.cursor = orders.length === 20 ? [last.created_at,last.id] : ['',''];
      await this.queueNotices();
    } finally { this.running = false; }
  }

  async expire(order) {
    const action = {action:'expire_payment',actor:'admin',key:'payment-expired:'+order.id,reason:expiryReason,expectedVersion:order.version};
    if (order.payment_method==='autogopay') await this.autoPayment.cancel(order,action);
    else await this.api.action(order.id,action);
  }

  async queueNotices() {
    const {results:orders} = await this.api.db.prepare(`
      SELECT o.id,o.buyer FROM order_actions a JOIN orders o ON o.id=a.order_id
      WHERE a.action='expire_payment' AND o.status='cancelled' AND o.buyer LIKE 'tg:%'
        AND NOT EXISTS (SELECT 1 FROM order_actions n WHERE n.action_key='payment-expiry-notice:'||o.id)
      ORDER BY a.created_at,a.action_key LIMIT 30`).all();
    for (const order of orders) {
      const key = 'payment-expiry-notice:'+order.id;
      const message = renderMessage('MAZY STORE · PEMBAYARAN',[
        'ID Pesanan: '+order.id+'\nStatus: Pembayaran kedaluwarsa',
        'Batas waktu pembayaran habis. Pesanan dibatalkan otomatis. Gunakan /menu untuk membuat pesanan baru. Jika uang sudah terpotong, hubungi admin melalui /chat dan jangan bayar ulang.',
      ]);
      await this.transport.text(order.buyer,message,key,{buyer:order.buyer,orderId:order.id,role:'admin',kind:'relay',purpose:'transaction',audience:'buyer'});
      await this.api.db.prepare("INSERT OR IGNORE INTO order_actions(action_key,order_id,action,actor) VALUES (?,?,'expiry_notice_queued','bot')").bind(key,order.id).run();
    }
  }
}
