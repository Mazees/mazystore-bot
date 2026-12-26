import { isManualOrder } from '../fulfillment.js';
import { availability } from '../inventory.js';
import { literal } from '../telegram.js';
const rupiahFormat = new Intl.NumberFormat('id-ID',{maximumFractionDigits:2});
export const money = rupiah => 'Rp'+rupiahFormat.format(Number(rupiah));
export const statusLabels = {
  awaiting_payment: 'Menunggu bayar', awaiting_proof: 'Menunggu bukti', review: 'Verifikasi pembayaran',
  processing: 'Sedang diproses', refund_pending: 'Menunggu refund', completed: 'Selesai', cancelled: 'Dibatalkan', refunded: 'Refund selesai',
};
export const phone = buyer => buyer.startsWith('tg:')?buyer.slice(3):buyer.split('@')[0];
export const orderStatus = o => o.status==='processing' && ['attention','uncertain'].includes(o.supplier_state) ? 'Perlu ditangani' : o.giveaway_id && o.status==='processing' && o.delivery_mode==='manual' ? 'Menunggu pengiriman admin' :
  o.status === 'refund_pending' ? o.refund_accepted ? 'Menunggu pengembalian uang' : 'Menunggu persetujuan refund buyer' : statusLabels[o.status];
export function date(value) {
  if (!value) return 'Belum ada';
  const parsed = new Date(value.includes('T') ? value : value.replace(' ', 'T') + 'Z');
  return Number.isNaN(parsed.getTime()) ? 'Tidak diketahui' : new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' }).format(parsed);
}
export function screen(path, body, { notice = '', input = false, root = false, compact = false } = {}) {
  if(compact)return [root?'*MAZY STORE · ADMIN*':`*${path}*`,notice,body].filter(Boolean).join('\n\n');
  return renderMessage('MAZY STORE · ADMIN', [root ? '' : `*${path}*`, notice, body, input ? 'Ketik isian di chat. Pilih Kembali atau Beranda melalui tombol Menu.' : '']);
}
export function orderDetails(o) {
  return `${o.id}${o.giveaway_id ? '\nJenis: Giveaway' : ''}\nBuyer: ${phone(o.buyer)}\nProduk: ${o.product}\nVarian: ${o.variant}\nJumlah: ${o.quantity}\nHarga satuan: ${money(o.unit_price)}\n${o.total>o.unit_price*o.quantity?`Biaya pesanan: ${money(o.total-o.unit_price*o.quantity)}\n`:''}Total: ${money(o.total)}\nDibuat: ${date(o.created_at)}\nPenyerahan: ${isManualOrder(o) ? 'Manual' : o.supplier_id ? 'Supplier API' : 'Otomatis'}\nStatus: ${orderStatus(o)}\n${o.supplier_id ? `Modal supplier: ${money(o.supplier_cost)}\n${o.supplier_ref ? `Referensi supplier: ${o.supplier_ref}\n` : ''}` : ''}${o.cancel_requested ? 'Ada permintaan pembatalan.\n' : ''}${o.status === 'review' ? `Bukti: ${o.proof_relay === 'sent' ? 'sudah diteruskan ke Telegram admin' : 'penerusan belum terkonfirmasi'}.\nCari gambar pada notifikasi nomor order ini.\n` : ''}`;
}
export function variantDetails(v,price=v.price,liveStock=null,supplierName=null) {
  return `${v.name}\nHarga: ${price==null?'Belum tersedia':money(price)}\n${v.supplier_markup==null?'':`Untung per unit: ${money(v.supplier_markup)}\n`}Penyerahan: ${v.supplier_id ? 'Supplier API' : v.delivery_mode === 'auto' ? 'Otomatis' : 'Manual'}\n${v.supplier_id?`Supplier: ${supplierName?literal(supplierName):'Nama belum tersedia'}\n`:''}${liveStock==null?availability(v):`Stok: ${liveStock}`}${v.delivery_mode === 'auto' ? `\nDipesan: ${v.stock_reserved || 0}\nTerjual: ${v.stock_sold || 0}` : ''}\n\n*Deskripsi*\n${v.terms}${v.supplier_id?'\n\n*Pesan Penyerahan*\n'+(v.delivery_template?literal(v.delivery_template):'Menggunakan pesan bawaan'):''}`;
}
import { renderMessage } from '../ui.js';
