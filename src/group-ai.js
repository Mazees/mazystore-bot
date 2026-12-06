const budgetKey = 'group-ai:budget';
const dayFormat = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Jakarta'});
const instructions = 'Kamu asisten publik Mazy Store. Jawab pertanyaan tentang produk dan penggunaan akun secara singkat dalam bahasa Indonesia. Bila detail produk atau kebijakan toko belum diketahui, arahkan ke admin. Jangan mengarang harga, stok, garansi, atau jaminan keamanan. Jangan minta kredensial atau OTP.';

function questionFromMention(message, username) {
  if (!message?.text || !username || message.is_automatic_forward) return '';
  if (message.sender_chat) {
    // Telegram uses a synthetic bot sender when an admin posts as the group.
    if (message.sender_chat.id !== message.chat.id) return '';
  } else if (!message.from || message.from.is_bot) return '';
  const entities = message.entities || [];
  if (entities.some(entity => entity.type === 'bot_command' && entity.offset === 0)) return '';
  const tag = '@' + username.toLowerCase();
  const mentions = entities.filter(({type, offset, length}) =>
    type === 'mention' && message.text.slice(offset, offset + length).toLowerCase() === tag
  );
  if (!mentions.length) return '';
  let text = message.text;
  for (const {offset, length} of mentions.sort((a, b) => b.offset - a.offset)) {
    text = text.slice(0, offset) + ' ' + text.slice(offset + length);
  }
  return [...text.trim()].slice(0, 800).join('');
}

export class GroupAi {
  constructor({client, local, settings, dailyLimit, report = () => {}, request = fetch}) {
    Object.assign(this, {client, local, settings, dailyLimit, report, request});
    this.controller = new AbortController();
    this.nextRequestAt = 0;
  }

  handle(update) {
    if (!this.dailyLimit || this.running || this.controller.signal.aborted || Date.now() < this.nextRequestAt) return;
    const me = this.client.me;
    const question = questionFromMention(update.message, me?.username);
    if (!question) return;
    const key = 'telegram:group-ai:update:' + update.update_id;
    if (this.local.hasSeen(key)) return;
    const settings = this.settings();
    if (!settings) return;
    const day = dayFormat.format(new Date());
    const budget = this.local.authGet(budgetKey);
    const count = budget?.day === day ? budget.count : 0;
    if (count >= this.dailyLimit) return;
    this.local.markSeen(key);
    this.running = this.reply(update.message, me.id, question, settings, {day, count:count + 1})
      .catch(error => {
        if (!this.controller.signal.aborted) this.report({code:'GROUP_AI',status:error.status || 0});
      }).finally(() => { this.running = null; });
  }

  async reply(message, botId, question, settings, budget) {
    const chat_id = message.chat.id;
    const member = await this.client.call('getChatMember', {chat_id,user_id:botId}, 4000);
    if (!['administrator','creator'].includes(member?.status) || this.controller.signal.aborted) return;

    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(12000)]);
    const endpoint = new URL(settings.baseURL);
    endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/responses';
    this.local.authSet(budgetKey, budget);
    this.nextRequestAt = Date.now() + 5000;
    const response = await this.request(endpoint, {
      method:'POST',
      headers:{Authorization:'Bearer ' + settings.apiKey,'Content-Type':'application/json'},
      body:JSON.stringify({model:settings.model,instructions,input:question,max_output_tokens:400,store:false}),
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(new Error('Provider AI grup menolak permintaan.'), {status:response.status});
    }

    const body = await response.json();
    const answer = body.output?.filter(item => item.type === 'message' && item.role === 'assistant')
      .flatMap(item => item.content || [])
      .map(part => part.type === 'output_text' ? part.text : part.type === 'refusal' ? part.refusal : '')
      .join('').trim();
    if (signal.aborted) return;
    await this.client.call('sendMessage', {
      chat_id,message_thread_id:message.message_thread_id,
      text:answer?.slice(0, 4000) || 'AI belum dapat menjawab. Hubungi admin jika butuh bantuan.',
      reply_parameters:{message_id:message.message_id},
      link_preview_options:{is_disabled:true},
    });
  }

  async stop() {
    this.controller.abort();
    await this.running;
  }
}
