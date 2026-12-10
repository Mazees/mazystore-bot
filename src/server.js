import express from 'express';

export function createApp(status, autoPayment) {
  const app = express();
  app.disable('x-powered-by');
  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.get('/readyz', (_req, res) => {
    const ready = status.telegram && status.database && !status.stopping;
    res.status(ready ? 200 : 503).json({ ready: Boolean(ready) });
  });
  app.post('/webhook/autogopay',express.raw({type:'application/json',limit:'32kb'}),async (req,res)=>{
    if(!autoPayment?.gateway.verify(req.body,req.get('X-Signature')))return res.sendStatus(401);
    let data;try{data=JSON.parse(req.body.toString('utf8'));}catch{return res.sendStatus(400);}
    if(data.event!=='transaction.received')return res.sendStatus(200);
    try {
      await autoPayment.webhook(data,req.body,req.get('X-Signature'));
      res.json({success:true});
    } catch { res.sendStatus(503); }
  });
  app.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  return app;
}
