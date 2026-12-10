const BASE_URL = 'https://v1-gateway.autogopay.site';

export class AutoGoPay {
  constructor(apiKey, fetcher = globalThis.fetch) {
    this.apiKey = apiKey;
    this.fetcher = fetcher;
  }
  async request(path, body) {
    if (!this.apiKey) throw new Error('AUTOGOPAY_API_KEY belum diatur.');
    const response = await this.fetcher(BASE_URL + path, {
      method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer ' + this.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(12000),
    });
    let result;
    try { result = await response.json(); } catch {
      throw Object.assign(new Error('Respons AutoGoPay bukan JSON.'), {code:'AUTOGOPAY_JSON',status:response.ok?503:response.status});
    }
    if (!response.ok || result?.success === false || !result || typeof result !== 'object')
      throw Object.assign(new Error('Permintaan AutoGoPay gagal.'), {code:'AUTOGOPAY_'+path.split('/').at(-1).toUpperCase(),status:response.ok?503:response.status});
    if(path==='/qris/generate' && (result.success!==true || !result.data))
      throw Object.assign(new Error('Respons generate tidak valid.'),{code:'AUTOGOPAY_GENERATE_FORMAT',status:503});
    return result.data ?? result;
  }
  async generate(amount) {
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 10000000)
      throw new Error('Nominal AutoGoPay tidak valid.');
    // Never automatically retry: a timeout may have created a live QRIS.
    const data = await this.request('/qris/generate', { amount });
    if (!data.transaction_id || !data.order_id || data.amount !== amount ||
        data.transaction_status !== 'pending' || !data.qr_string)
      throw new Error('Respons QRIS tidak valid; periksa dashboard sebelum mencoba lagi.');
    return data;
  }
  status(transactionId) {
    if (typeof transactionId !== 'string' || !transactionId) throw new Error('ID transaksi tidak valid.');
    return this.request('/qris/status', { transaction_id: transactionId });
  }
  cancel(transactionId) {
    if (typeof transactionId !== 'string' || !transactionId) throw new Error('ID transaksi tidak valid.');
    return this.request('/qris/cancel', { transaction_id: transactionId });
  }
}
