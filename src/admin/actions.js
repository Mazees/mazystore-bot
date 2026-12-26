import { isManualOrder } from '../fulfillment.js';
import { orderStatus, money } from './render.js';
import { claimMessage } from '../contact.js';
import { renderMessage } from '../ui.js';

export function orderActions(order) {
  const choices = [];
  if(!order.buyer.startsWith('tg:'))return choices;
  if (order.cancel_requested && ['awaiting_proof','review','processing'].includes(order.status)) choices.push({ id: 'clear_cancel', label: 'Lanjutkan setelah kesepakatan buyer' });
  if (order.status === 'review') {
    if (!order.cancel_requested) choices.push({ id: 'approve', label: 'Setujui pembayaran' });
    choices.push({ id: 'reject_proof', label: 'Minta bukti ulang' });
  }
  if (order.status === 'processing' && (!order.supplier_id || isManualOrder(order) || order.supplier_state==='attention')) {
    choices.push({ id: 'complete', label: 'Tandai pesanan selesai' });
    choices.push(order.giveaway_id ? {id:'cancel',label:'Batalkan Giveaway sebelum dikirim'} : {id:'refund',label:'Tawarkan refund ke buyer'});
  }
  if (['awaiting_payment','awaiting_proof','review'].includes(order.status)) choices.push({ id: 'cancel', label: 'Batalkan pesanan' });
  if (order.status === 'refund_pending' && order.refund_accepted) choices.push({ id: 'refund_complete', label: 'Tandai uang refund dikembalikan' });
  if (order.status === 'completed' && !order.giveaway_id) choices.push({ id: 'post', label: 'Posting testimoni ke saluran' });
  choices.push({ id: 'contact', label: 'Hubungi buyer' });
  return choices;
}
export async function orderMenuActions(order,support) {
  const options=orderActions(order);
  const contact=options.find(option=>option.id==='contact');
  if(!contact)return options;
  const url=await support?.checkedTopicUrl(order.buyer);
  contact.buttonText='Hubungi Buyer';
  if(url){
    contact.label='Perbarui Topik';
    contact.buttonOnly=true;
    options.splice(options.indexOf(contact),0,{id:'contactTopic',label:'Buka Topik Buyer',buttonOnly:true,url});
  }
  return options;
}
export const actionLabels = {
  approve: 'Setujui pembayaran', reject_proof: 'Minta bukti ulang', complete: 'Selesaikan pesanan',
  refund: 'Tawarkan refund ke buyer', refund_complete: 'Konfirmasi refund selesai', cancel: 'Batalkan pesanan', clear_cancel: 'Lanjutkan setelah kesepakatan buyer',
};
export const requiresReason = action => ['reject_proof','cancel','refund'].includes(action);
export async function executeOrderAction(api, order, pending, autoPayment) {
  const action = {key:pending.key,action:pending.action,actor:'admin',reason:pending.reason || '',expectedVersion:pending.version};
  if (pending.action !== 'cancel' || order.payment_method !== 'autogopay') return api.action(order.id,action);
  const updated = await autoPayment.cancel(order,action);
  if (updated.status === 'cancelled') return updated;
  const paid = ['processing','completed','refund_pending','refunded'].includes(updated.status);
  const message = paid
    ? 'Pembayaran sudah terverifikasi. Gunakan alur refund jika perlu mengembalikan dana.'
    : 'Pembatalan QRIS belum dikonfirmasi AutoGoPay. Cek status transaksi di dashboard sebelum mencoba lagi.';
  throw Object.assign(new Error(message), {status:409,code:'API_AUTOGOPAY_CANCEL',orderId:order.id,uncertain:!paid});
}
export async function notifyOrderAction(updated, pending, send, tickets=false) {
  const content = pending.action === 'approve' && isManualOrder(updated)
    ? claimMessage(updated, tickets)
    : renderMessage('MAZY STORE · PESANAN', [`ID Pesanan: ${updated.id}\nStatus: ${orderStatus(updated)}`, pending.reason ? `Catatan admin: ${pending.reason}` : '', pending.action === 'approve' && updated.supplier_id ? 'Pembayaran disetujui. Pesanan sedang diproses.' : pending.action === 'approve' && updated.delivery_mode === 'auto' ? 'Pembayaran disetujui. Barang dari stok sedang disiapkan untuk dikirim otomatis. Status menjadi Selesai setelah seluruh barang berhasil dikirim bot.' : pending.action === 'refund' ? `Admin menawarkan refund sebesar ${money(updated.total)}. Uang belum dikembalikan.\n/setujui - Setujui refund agar admin dapat mengembalikan uang\n/chat - Hubungi admin jika belum sepakat` : pending.action === 'reject_proof' ? 'Silakan kirim ulang foto bukti pembayaran.\n/batal - Batalkan pesanan langsung' : pending.action === 'clear_cancel' ? 'Permintaan pembatalan ditutup sesuai kesepakatan.' : '/pesanan untuk melihat status.']);
  await send(updated.buyer, content, { buyer: updated.buyer, orderId: updated.id, role: 'admin', kind: 'relay', purpose: 'transaction',audience:'buyer',...(pending.action === 'reject_proof' ? {proofReason:pending.reason} : {}) });
}
