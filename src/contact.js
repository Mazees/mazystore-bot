import { renderMessage } from './ui.js';
export function telegramLink(username,message='') {
  if(!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(username))throw new Error('Username Telegram admin tidak valid.');
  return 'https://t.me/'+username+(message?'?text='+encodeURIComponent(message):'');
}
export function claimDestination(adminUsername,order) {
  if(order.status!=='processing'||order.delivery_mode==='auto')throw new Error('CLAIM hanya tersedia untuk pesanan manual Diproses.');
  return telegramLink(adminUsername,`CLAIM PEMBELIAN\n\nID: ${order.id}\nBuyer: ${order.buyer}\nProduk: ${order.product}\nVarian: ${order.variant}\nJumlah: ${order.quantity}\nTotal: Rp${Number(order.total).toLocaleString('id-ID')}`);
}
export async function claimMessage(_api,adminUsername,order,tickets=false) {
  const instruction=tickets ? 'Pembayaran disetujui. Tekan Klaim Pesanan. Balasan admin akan langsung masuk ke chat bot ini.' :
    'Pembayaran disetujui. Gunakan tombol CLAIM untuk menghubungi admin, lalu kirim draft rincian pembelian.';
  const text=renderMessage('MAZY STORE | CLAIM',[`ID Pesanan: ${order.id}\nProduk: ${order.product}\nVarian: ${order.variant}\nJumlah: ${order.quantity}\nTotal: Rp${Number(order.total).toLocaleString('id-ID')}\nStatus: Diproses`,instruction]);
  return tickets ? text : text+'\n\n'+claimDestination(adminUsername,order);
}
export function helpMessage(adminUsername) {return renderMessage('MAZY STORE | HUBUNGI ADMIN',['Bantuan produk dan pembayaran','Gunakan tombol untuk menghubungi admin langsung.'])+'\n\n'+telegramLink(adminUsername,'Halo admin Mazy Store, saya ingin bertanya tentang produk.');}
export function buyerContact(order) {
  if(!order.buyer.startsWith('tg:'))return renderMessage('ADMIN | RIWAYAT WHATSAPP',[`ID: ${order.id}\nBuyer lama: ${order.buyer.split('@')[0]}`,'Riwayat baca-saja. Akun ini tidak terhubung ke pelanggan Telegram.']);
  return renderMessage('ADMIN | HUBUNGI BUYER',[`Buyer: ${order.buyer.slice(3)}\nID Pesanan: ${order.id}`,'Buka profil pelanggan. Akses chat mengikuti pengaturan privasi pelanggan.'])+'\n\ntg://user?id='+order.buyer.slice(3);
}
