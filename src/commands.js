import { telegramId } from './telegram.js';

export const buyerCommands = [
  {command:'start',description:'Buka beranda Mazy Store'},
  {command:'menu',description:'Lihat katalog produk'},
  {command:'stok',description:'Lihat ketersediaan stok'},
  {command:'pesanan',description:'Lihat pesanan aktif'},
  {command:'chat',description:'Hubungi admin'},
  {command:'done',description:'Lanjutkan pengiriman bukti pembayaran'},
  {command:'batal',description:'Batalkan pesanan sebelum pembayaran disetujui'},
  {command:'setujui',description:'Setujui penawaran refund'},
  {command:'id',description:'Lihat ID Telegram akunmu'},
];
export const adminCommands = [
  ...buyerCommands.map(command=>command.command==='setujui'?{...command,description:'Setujui pembayaran atau refund sesuai konteks'}:command),
  {command:'admin',description:'Buka menu pengelolaan toko'},
  {command:'post',description:'Posting testimoni dari detail pesanan Selesai'},
  {command:'selesai',description:'Reply pesanan untuk menandai selesai'},
  {command:'tolakbukti',description:'Reply bukti dengan alasan penolakan'},
  {command:'refund',description:'Reply pesanan dengan alasan refund'},
  {command:'refundselesai',description:'Reply pesanan untuk menyelesaikan refund'},
  {command:'lanjutkan',description:'Reply pesanan untuk menutup permintaan pembatalan'},
];
export async function registerPublicCommands(client) {
  await client.call('setMyCommands',{commands:buyerCommands,scope:{type:'default'}});
  await client.call('setChatMenuButton',{menu_button:{type:'commands'}});
}
export function registerAdminCommands(client,adminId) {
  return client.call('setMyCommands',{commands:adminCommands,scope:{type:'chat',chat_id:telegramId(adminId)}});
}
