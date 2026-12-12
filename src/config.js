import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { validateQris } from './qris.js';

export function loadConfig(env = process.env) {
  const required = ['TELEGRAM_BOT_TOKEN','ADMIN_TELEGRAM_ID','ADMIN_TELEGRAM_USERNAME', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_DATABASE_ID', 'CLOUDFLARE_API_TOKEN', 'DATA_KEY'];
  for (const key of required) if (!env[key] || env[key].startsWith('replace-')) throw new Error(`Isi ${key} di .env terlebih dahulu.`);
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(env.TELEGRAM_BOT_TOKEN)) throw new Error('TELEGRAM_BOT_TOKEN tidak valid. Ambil token dari BotFather.');
  if (!/^[1-9]\d{0,15}$/.test(env.ADMIN_TELEGRAM_ID)) throw new Error('ADMIN_TELEGRAM_ID harus ID numerik akun admin.');
  if (!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(env.ADMIN_TELEGRAM_USERNAME)) throw new Error('ADMIN_TELEGRAM_USERNAME tanpa @ atau link.');
  if (!/^[a-f\d]{64}$/i.test(env.DATA_KEY)) throw new Error('DATA_KEY harus 64 karakter hex.');
  if (!/^[a-f\d]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID)) throw new Error('CLOUDFLARE_ACCOUNT_ID harus 32 karakter hex.');
  if (!/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(env.CLOUDFLARE_DATABASE_ID)) throw new Error('CLOUDFLARE_DATABASE_ID harus UUID D1.');
  if (/\s/.test(env.CLOUDFLARE_API_TOKEN)) throw new Error('CLOUDFLARE_API_TOKEN tidak boleh berisi spasi.');
  const maxQuantity = Number(env.MAX_QUANTITY || 100);
  const maxImageBytes = Number(env.MAX_IMAGE_BYTES || 5242880);
  const groupAiDailyLimit = Number(env.GROUP_AI_DAILY_LIMIT || 100);
  const ticketForumId = env.TICKET_FORUM_ID?.trim() || '';
  if (ticketForumId && !/^-100\d+$/.test(ticketForumId)) throw new Error('TICKET_FORUM_ID harus ID supergrup Telegram yang diawali -100.');
  if (!Number.isSafeInteger(maxQuantity) || maxQuantity < 1 || maxQuantity > 100) throw new Error('MAX_QUANTITY harus 1–100.');
  if (!Number.isSafeInteger(maxImageBytes) || maxImageBytes < 1 || maxImageBytes > 5242880) throw new Error('MAX_IMAGE_BYTES maksimal 5242880.');
  if (!Number.isSafeInteger(groupAiDailyLimit) || groupAiDailyLimit < 0) throw new Error('GROUP_AI_DAILY_LIMIT harus bilangan bulat nonnegatif.');
  const qris = (env.QRIS_PAYLOAD || (env.QRIS_PAYLOAD_FILE ? readFileSync(resolve(env.QRIS_PAYLOAD_FILE), 'utf8') : '')).trim();
  if (!qris) throw new Error('Isi QRIS_PAYLOAD atau QRIS_PAYLOAD_FILE di .env.');
  const { merchant } = validateQris(qris, env.EXPECTED_MERCHANT || 'MZ STORE');
  return {autogopayKey:env.AUTOGOPAY_API_KEY?.trim() || '',botToken:env.TELEGRAM_BOT_TOKEN,adminId:'tg:'+env.ADMIN_TELEGRAM_ID,adminUsername:env.ADMIN_TELEGRAM_USERNAME,accountId:env.CLOUDFLARE_ACCOUNT_ID,databaseId:env.CLOUDFLARE_DATABASE_ID,apiToken:env.CLOUDFLARE_API_TOKEN,dataKey:env.DATA_KEY,dataDir:resolve(env.TELEGRAM_DATA_DIR || 'data/telegram'),qris,merchant,maxQuantity,maxImageBytes,groupAiDailyLimit,ticketForumId,logLevel:env.LOG_LEVEL || 'info'};
}
