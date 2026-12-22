import { telegramId } from './telegram.js';

export const buyerCommands = [
  {command:'start',description:'Buka beranda Mazy Store'},
  {command:'menu',description:'Lihat katalog produk'},
  {command:'pesanan',description:'Lihat pesanan aktif'},
  {command:'chat',description:'Hubungi admin'},
  {command:'done',description:'Lanjutkan pengiriman bukti pembayaran'},
  {command:'sudahbayar',description:'Periksa pembayaran AutoGoPay'},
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
  await client.call('setMyCommands',{commands:buyerCommands,scope:{type:'all_private_chats'}});
  // Remove the old default list, which Telegram also shows in groups.
  await client.call('deleteMyCommands',{scope:{type:'default'}});
  await client.call('setChatMenuButton',{menu_button:{type:'commands'}});
}
export function registerAdminCommands(client,adminId) {
  return client.call('setMyCommands',{commands:adminCommands,scope:{type:'chat',chat_id:telegramId(adminId)}});
}

export async function registerSupportCommands(client,forumId,adminId) {
  const chat_id=forumId;
  const commands=[
    {command:'hubungi',description:'Buka chat pribadi buyer di topik ini'},
    {command:'pesanan',description:'Lihat riwayat pesanan buyer di topik ini'},
    {command:'catatan',description:'Tulis catatan internal di topik ini'},
  ];
  const scopes=[
    {type:'chat',chat_id},
    {type:'chat_administrators',chat_id},
    {type:'chat_member',chat_id,user_id:Number(telegramId(adminId))},
  ];
  const [forum]=await Promise.allSettled(scopes.map(scope=>client.call('setMyCommands',{commands,scope})));
  if(forum.status==='rejected')throw forum.reason;
}

export const aiCommands = [
  {command:'start',description:'Buka asisten admin AI'},
  {command:'reset',description:'Kosongkan konteks percakapan AI'},
  {command:'batal',description:'Hentikan proses AI yang berjalan'},
  {command:'stokdata',description:'Siapkan teks barang untuk tambah atau edit stok'},
  {command:'web',description:'Buka alat browser dan pembaca dokumentasi'},
];

export async function registerAiCommands(client,adminId,language) {
  const chat_id=telegramId(adminId);
  const scope={type:'chat',chat_id};
  const language_code=language?.match(/^[a-z]{2}(?=$|-)/i)?.[0].toLowerCase();
  await client.call('setMyCommands',{commands:aiCommands,scope,...(language_code ? {language_code} : {})},6000);
  await client.call('setChatMenuButton',{chat_id,menu_button:{type:'commands'}},6000);
}
