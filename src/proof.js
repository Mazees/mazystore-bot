import { renderMessage } from './ui.js';

export const needsProof = order => order?.status === 'awaiting_proof' || order?.status === 'review' && (order.proof_relay !== 'sent' || order.cancel_requested);
export const proofKeyboard = {resize_keyboard:true,is_persistent:true,force_reply:true,input_field_placeholder:'Kirim foto bukti pembayaran',keyboard:[[{text:'Batalkan pesanan',style:'danger'}]]};
export function proofCaption(notice = '', reason = '') {
  const note = reason ? 'Catatan admin: ' + (reason.length > 350 ? reason.slice(0,350) + '… (lihat catatan lengkap di atas)' : reason) : '';
  return renderMessage('KIRIM BUKTI BAYAR', ['*Kirim screenshot pembayaran ke chat ini.*']) + (note ? '\n\n' + note : '') + (notice ? '\n\n' + notice : '') + '\n\n────────────────────\nTekan klip → pilih foto → kirim.\n────────────────────';
}
