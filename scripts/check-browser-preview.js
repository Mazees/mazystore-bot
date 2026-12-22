import assert from 'node:assert/strict';
import { BrowserPreview } from '../src/admin/browser-preview.js';

const requests=[];
const browser={previewFrame:async()=>frame};
let frame={image:Buffer.from('first frame'),host:'example.com'};
const preview=new BrowserPreview({
  client:{call:async(method,data)=>{requests.push({method,data});return {message_id:41};}},
  chatId:'1234',getBrowser:()=>browser,
});

await preview.during(async()=>{},'Sedang membaca halaman web…');
await preview.finish('Menunggu konfirmasi');
assert.deepEqual(requests.map(item=>item.method),['sendPhoto','editMessageCaption']);
assert.equal(requests[0].data.protect_content,true);
assert.equal(requests[1].data.message_id,41);

preview.nextAt=0;
await preview.update();
assert.equal(requests.length,2,'unchanged screenshots are skipped');
frame={image:Buffer.from('second frame'),host:'example.com'};
await preview.update();
assert.equal(requests.length,2,'screenshots are throttled');
preview.nextAt=0;
await preview.update();
assert.equal(requests.at(-1).method,'editMessageMedia');
assert.equal(requests.at(-1).data.message_id,41);
assert.equal(requests.at(-1).data.media.media,'attach://browser_frame');
assert.deepEqual(requests.at(-1).data.browser_frame,frame.image);

frame={restricted:true};
preview.nextAt=0;
await preview.update();
assert.equal(requests.at(-1).data.message_id,41);
assert.match(requests.at(-1).data.media.caption,/data sensitif/);
assert.equal(requests.at(-1).data.browser_frame.toString('ascii',1,4),'PNG');
assert.equal(requests.filter(item=>item.method==='sendPhoto').length,1);
console.log('Browser preview: one protected photo, in-place edits, rate limit, and private-page placeholder passed.');
