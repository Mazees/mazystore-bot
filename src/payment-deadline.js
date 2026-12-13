import { date } from './admin/render.js';

const minutes = 10;
export const paymentDue = `orders.created_at <= datetime('now', '-${minutes} minutes')`;
export const expiryReason = 'Batas waktu pembayaran habis.';
export const scheduledExpiryReason = expiryReason+' Terdeteksi oleh pemeriksaan otomatis.';
export const expiryNoticeFresh = `o.created_at > datetime('now', '-${minutes+1} minutes')`;
export const unpublishedAutoQr = "state='generating' AND transaction_id IS NULL AND provider_order_id IS NULL AND qr_string IS NULL";

export function paymentDeadline(order) {
  const timestamp = order.created_at.includes('T') ? order.created_at : order.created_at.replace(' ','T')+'Z';
  return Date.parse(timestamp) + minutes * 60000;
}

export function paymentDeadlineText(order) {
  return 'Pembayaran berlaku sampai ' + date(new Date(paymentDeadline(order)).toISOString()) + ' WIB.';
}
