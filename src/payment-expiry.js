import { money } from './admin/render.js';
import { expiryReason, scheduledExpiryReason, expiryNoticeFresh, paymentDue } from './payment-deadline.js';
import { renderMessage } from './ui.js';

const eligibleNotice = `a.action='expire_payment' AND a.reason=? AND o.status='cancelled' AND o.buyer LIKE 'tg:%'
  AND ${expiryNoticeFresh}
  AND NOT EXISTS(SELECT 1 FROM orders newer WHERE newer.buyer=o.buyer AND (newer.created_at,newer.rowid)>(o.created_at,o.rowid))
  AND NOT EXISTS(SELECT 1 FROM order_actions p WHERE p.order_id=o.id AND p.action='late_settlement')`;

export class PaymentExpiry {
  constructor(api, autoPayment, transport, report) {
    Object.assign(this,{api,autoPayment,transport,report});
    this.cursor = ['',''];
    this.reconcileCursor = ['',''];
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const {results:orders} = await this.api.db.prepare(`
        SELECT id,buyer,payment_method,status,version,created_at FROM orders
        WHERE ${paymentDue} AND (created_at,id) > (?,?) AND buyer LIKE 'tg:%'
          AND (status='awaiting_payment' OR status='awaiting_proof' AND payment_method='manual')
        ORDER BY created_at,id LIMIT 20`).bind(...this.cursor).all();
      for (let offset=0; offset<orders.length; offset+=4) {
        await Promise.all(orders.slice(offset,offset+4).map(order=>this.expire(order,{scheduled:true}).catch(error=>{
          if (error.status!==409) this.report({code:error.code || 'PAYMENT_EXPIRY',status:error.status || 0,orderId:order.id});
        })));
        await this.queueNotices();
      }
      const last = orders.at(-1);
      this.cursor = orders.length === 20 ? [last.created_at,last.id] : ['',''];
      if(!orders.length)await this.queueNotices();
    } finally { this.running = false; }
  }

  async expire(order,{scheduled=false} = {}) {
    const action = {action:'expire_payment',actor:'admin',key:'payment-expired:'+order.id,reason:scheduled?scheduledExpiryReason:expiryReason,expectedVersion:order.version};
    return order.payment_method==='autogopay' ? this.autoPayment.expire(order,action) : this.api.action(order.id,action);
  }

  async shouldSendNotice(orderId,buyer) {
    return Boolean(await this.api.db.prepare(`SELECT 1 FROM order_actions a JOIN orders o ON o.id=a.order_id
      WHERE ${eligibleNotice} AND o.id=? AND o.buyer=? LIMIT 1`).bind(scheduledExpiryReason,orderId,buyer).first());
  }

  async reconcileExpired() {
    if(this.reconciling)return;
    this.reconciling=true;
    try {
      const {results}=await this.api.db.prepare(`SELECT p.*,orders.buyer,orders.status AS order_status,orders.version AS order_version
        FROM autogopay_payments p JOIN orders ON orders.id=p.order_id
        WHERE p.state='pending' AND (
          orders.status='cancelled' AND orders.last_action_key='payment-expired:'||orders.id
          OR orders.status='awaiting_payment' AND orders.cancel_requested=1 AND NOT (${paymentDue})
        )
          AND (p.created_at,p.order_id)>(?,?) ORDER BY p.created_at,p.order_id LIMIT 8`).bind(...this.reconcileCursor).all();
      const last=results.at(-1);
      this.reconcileCursor=results.length===8 ? [last.created_at,last.order_id] : ['',''];
      for(let offset=0;offset<results.length;offset+=4){
        await Promise.all(results.slice(offset,offset+4).map(payment=>{
          const order={id:payment.order_id,buyer:payment.buyer,status:payment.order_status,version:payment.order_version,payment_method:'autogopay',cancel_requested:1};
          const task=order.status==='awaiting_payment'
            ? this.autoPayment.cancel(order,{actor:order.buyer,action:'cancel',background:true,key:'cancel-retry:'+order.id})
            : this.autoPayment.reconcileCancellation(payment,{action:'expire_payment'});
          return task.catch(error=>this.report({code:error.code || 'EXPIRED_PAYMENT_RECONCILE',status:error.status || 0,orderId:order.id}));
        }));
      }
      await this.queueLatePaymentNotices();
    } finally { this.reconciling=false; }
  }

  async queueNotices() {
    const {results:orders} = await this.api.db.prepare(`
      SELECT o.id,o.buyer FROM order_actions a JOIN orders o ON o.id=a.order_id
      WHERE ${eligibleNotice}
        AND NOT EXISTS (SELECT 1 FROM order_actions n WHERE n.action_key='payment-expiry-notice:'||o.id)
      ORDER BY a.created_at,a.action_key LIMIT 30`).bind(scheduledExpiryReason).all();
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

  async queueLatePaymentNotices() {
    const {results}=await this.api.db.prepare(`SELECT o.id,o.buyer,o.total,p.transaction_id
      FROM order_actions a JOIN orders o ON o.id=a.order_id JOIN autogopay_payments p ON p.order_id=o.id
      WHERE a.action='late_settlement' AND o.buyer LIKE 'tg:%'
        AND NOT EXISTS(SELECT 1 FROM order_actions n WHERE n.action_key='late-payment-notice:'||o.id)
      ORDER BY a.created_at,a.action_key LIMIT 30`).all();
    for(const order of results){
      const key='late-payment-notice:'+order.id;
      const details='ID Pesanan: '+order.id+'\nTotal: '+money(order.total);
      const context={buyer:order.buyer,orderId:order.id,role:'admin',kind:'relay',purpose:'transaction'};
      await this.transport.text(order.buyer,renderMessage('MAZY STORE · PEMBAYARAN TERDETEKSI',[
        details,'Dana terdeteksi setelah pesanan ditutup. Hubungi admin lewat /chat untuk penanganan dana pesanan ini.',
      ]),key+':buyer',{...context,audience:'buyer'});
      await this.transport.text(this.transport.config.adminId,renderMessage('ADMIN · PEMBAYARAN SETELAH PESANAN DITUTUP',[
        details+'\nTransaksi AutoGoPay: '+order.transaction_id,'Periksa dana di dashboard dan tangani pengembalian kepada buyer.',
      ]),key+':admin',{...context,audience:'admin'});
      await this.api.db.prepare("INSERT OR IGNORE INTO order_actions(action_key,order_id,action,actor) VALUES (?,?,'late_payment_notice_queued','bot')").bind(key,order.id).run();
    }
  }
}
