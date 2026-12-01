import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

const template = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
const env = template.replace('replace-with-64-hex-characters', randomBytes(32).toString('hex'));
try {
  await writeFile(new URL('../.env', import.meta.url), env, { flag: 'wx', mode: 0o600 });
  console.log('.env dibuat dengan secret acak. Isi TELEGRAM_BOT_TOKEN, ADMIN_TELEGRAM_ID, ADMIN_TELEGRAM_USERNAME, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_DATABASE_ID, CLOUDFLARE_API_TOKEN, dan PORT. Jangan bagikan .env.');
} catch (error) {
  if (error.code === 'EEXIST') console.log('.env sudah ada; tidak ditimpa.');
  else throw error;
}

const workerTemplate = await readFile(new URL('../worker/wrangler.jsonc', import.meta.url), 'utf8');
try {
  await writeFile(new URL('../worker/wrangler.local.jsonc', import.meta.url), workerTemplate, { flag: 'wx', mode: 0o600 });
  console.log('worker/wrangler.local.jsonc dibuat. Isi database_id di file lokal ini saat menyiapkan D1; file ini diabaikan Git.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
