import { money } from './admin/render.js';
import { renderMessage } from './ui.js';
export function telegramLink(username,message='') {
  if(!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(username))throw new Error('Username Telegram admin tidak valid.');
  return 'https://t.me/'+username+(message?'?text='+encodeURIComponent(message):'');
}
const claimTitle = 'MAZY STORE | CLAIM';
export const isClaimMessage = text => text.startsWith(renderMessage(claimTitle));
export function claimMessage(order,tickets=false) {
  const instruction=tickets ? 'Pembayaran disetujui. Tekan Klaim Pesanan. Balasan admin akan langsung masuk ke chat bot ini.' :
    'Pembayaran disetujui. Klaim lewat bot belum tersedia. Cek kembali lewat Pesanan saya.';
  return renderMessage(claimTitle,[`ID Pesanan: ${order.id}\nProduk: ${order.product}\nVarian: ${order.variant}\nJumlah: ${order.quantity}\nTotal: ${money(order.total)}\nStatus: Diproses`,instruction]);
}
export function helpMessage(adminUsername) {return renderMessage('MAZY STORE | HUBUNGI ADMIN',['Bantuan produk dan pembayaran','Gunakan tombol untuk menghubungi admin langsung.'])+'\n\n'+telegramLink(adminUsername,'Halo admin Mazy Store, saya ingin bertanya tentang produk.');}
export function buyerContact(order) {
  if(!order.buyer.startsWith('tg:'))return renderMessage('ADMIN | RIWAYAT WHATSAPP',[`ID: ${order.id}\nBuyer lama: ${order.buyer.split('@')[0]}`,'Riwayat baca-saja. Akun ini tidak terhubung ke pelanggan Telegram.']);
  return renderMessage('ADMIN | HUBUNGI BUYER',[`Buyer: ${order.buyer.slice(3)}\nID Pesanan: ${order.id}`,'Buka profil pelanggan. Akses chat mengikuti pengaturan privasi pelanggan.'])+'\n\ntg://user?id='+order.buyer.slice(3);
}
