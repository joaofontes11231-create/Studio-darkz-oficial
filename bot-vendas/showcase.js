// Vitrines (builder), canais, publicação e testes — montado em index.js
const { EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
module.exports = (app, c) => {
  const { db, one, all, run, client, ownerOf, brl, now, dmCfg, notify, deliverOrder, createPix, testStore } = c;
  db.exec(`CREATE TABLE IF NOT EXISTS showcases(id INTEGER PRIMARY KEY AUTOINCREMENT, store_id INTEGER, name TEXT, title TEXT DEFAULT '', description TEXT DEFAULT '',
    color TEXT DEFAULT '#5865f2', image TEXT DEFAULT '', thumbnail TEXT DEFAULT '', footer TEXT DEFAULT '', product_ids TEXT DEFAULT '[]', channel_id TEXT DEFAULT '', message_id TEXT DEFAULT '', updated_at INTEGER)`);
  const SV = ['name', 'title', 'description', 'color', 'image', 'thumbnail', 'footer', 'product_ids'];
  const url = (u) => /^https?:\/\//.test(u || '') ? u : null;
  const val = (b) => [b.name || 'Vitrine', b.title || '', b.description || '', /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#5865f2', b.image || '', b.thumbnail || '', b.footer || '',
    JSON.stringify((b.product_ids || []).slice(0, 25).map(Number))];
  const mine = (req, id) => one('SELECT * FROM showcases WHERE id=? AND store_id=?', id, req.st.id);

  app.get('/api/showcases', (req, res) => res.json(all('SELECT * FROM showcases WHERE store_id=? ORDER BY id DESC', req.st.id)));
  app.post('/api/showcases', (req, res) => res.json({ id: run(`INSERT INTO showcases(store_id,${SV},updated_at) VALUES(?,${SV.map(() => '?')},?)`, req.st.id, ...val(req.body), now()).lastInsertRowid }));
  app.put('/api/showcases/:id', (req, res) => { run(`UPDATE showcases SET ${SV.map(f => f + '=?')},updated_at=? WHERE id=? AND store_id=?`, ...val(req.body), now(), req.params.id, req.st.id); res.json({ ok: 1 }); });
  app.delete('/api/showcases/:id', (req, res) => { run('DELETE FROM showcases WHERE id=? AND store_id=?', req.params.id, req.st.id); res.json({ ok: 1 }); });

  // canais de texto do servidor da loja (e checagem se o bot está lá)
  app.get('/api/channels', async (req, res) => {
    try {
      const g = await client.guilds.fetch(req.st.guild_id), cs = await g.channels.fetch();
      res.json({ ok: true, guild: g.name, channels: [...cs.values()].filter(x => x && [0, 5].includes(x.type)).map(x => ({ id: x.id, name: x.name })).sort((a, b) => a.name.localeCompare(b.name)) });
    } catch { res.json({ ok: false, channels: [], error: 'Bot não encontrado nesse servidor (convide o bot) ou guild_id inválido.' }); }
  });

  const build = (sc) => {
    const ps = JSON.parse(sc.product_ids || '[]').map(id => one('SELECT * FROM products WHERE id=? AND store_id=? AND active=1', id, sc.store_id)).filter(Boolean);
    const e = new EmbedBuilder().setColor(sc.color || '#5865f2').setDescription(sc.description || '\u200b');
    if (sc.title) e.setTitle(sc.title.slice(0, 256));
    if (url(sc.image)) e.setImage(sc.image);
    if (url(sc.thumbnail)) e.setThumbnail(sc.thumbnail);
    if (sc.footer) e.setFooter({ text: sc.footer.slice(0, 2048) });
    const components = ps.length ? [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('cat').setPlaceholder('Selecione um produto')
      .addOptions(ps.map(p => ({ label: p.name.slice(0, 100), description: brl(p.price), value: String(p.id) })))),
      new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('cart').setLabel('Carrinho').setEmoji('🧺').setStyle(ButtonStyle.Primary))] : [];
    return { embeds: [e], components };
  };
  const chanOk = async (req, id) => { const ch = await client.channels.fetch(id); if (ch.guildId !== req.st.guild_id) throw new Error('Canal de outro servidor.'); return ch; };

  app.post('/api/showcases/:id/publish', async (req, res) => {
    try {
      const sc = mine(req, req.params.id), ch = await chanOk(req, req.body.channelId), payload = build(sc);
      if (!payload.components.length) return res.json({ ok: false, error: 'Adicione ao menos 1 produto ativo.' });
      let msg;
      if (sc.message_id && sc.channel_id === ch.id) { try { msg = await (await ch.messages.fetch(sc.message_id)).edit(payload); } catch {} }
      if (!msg) msg = await ch.send(payload);
      run('UPDATE showcases SET channel_id=?, message_id=? WHERE id=?', ch.id, msg.id, sc.id);
      res.json({ ok: true, url: msg.url });
    } catch (e) { res.json({ ok: false, error: e.message }); }
  });
  app.post('/api/showcases/:id/test', async (req, res) => {
    try {
      const sc = mine(req, req.params.id), payload = { content: '🧪 **TESTE** de vitrine (não publicada)', ...build(sc) };
      if (req.body.mode === 'dm') {
        const uid = String(req.body.userId || '').trim() || ownerOf(req.st);
        await (await client.users.fetch(uid)).send(payload); testStore.set(uid, req.st.id); // botões da DM usam esta loja
      } else await (await chanOk(req, req.body.channelId)).send(payload);
      res.json({ ok: true });
    } catch (e) { res.json({ ok: false, error: e.message.includes('50007') ? 'DM fechada para esse usuário.' : e.message }); }
  });

  // ---- testes de fluxo (nada é cobrado nem baixa estoque) ----
  const price = (st, p, code) => {
    let cp = null;
    if (code) { cp = one('SELECT * FROM store_coupons WHERE store_id=? AND code=? AND active=1', st.id, String(code).toUpperCase()); if (!cp || cp.uses_left === 0) return { error: 'Cupom inválido ou esgotado.' }; }
    return { amount: Math.max(0.01, Math.round(p.price * (1 - (cp ? cp.percent : 0) / 100) * 100) / 100), coupon: cp?.code || null, percent: cp?.percent || 0 };
  };
  const mkTest = (st, p, pr, uid, extra = '') => {
    const items = [{ id: p.id, name: p.name, price: p.price, qty: 1 }];
    const delivery = `**1x ${p.name}**\n🧪 ${p.mode === 'keys' ? '```\nCHAVE-DE-TESTE-XXXX\n```' : (p.content || 'conteúdo da entrega')}\n`;
    const id = run("INSERT INTO orders(store_id,user_id,username,product_id,product_name,coupon,amount,status,items,delivery,created_at,paid_at) VALUES(?,?,?,?,?,?,?,'test',?,?,?,?)",
      st.id, uid, 'teste', p.id, '🧪 ' + p.name + extra, pr.coupon, pr.amount, JSON.stringify(items), delivery, now(), now()).lastInsertRowid;
    return { id, items, order: one('SELECT * FROM orders WHERE id=?', id) };
  };
  const prep = (req) => {
    const p = one('SELECT * FROM products WHERE id=? AND store_id=?', req.body.product_id, req.st.id);
    if (!p) return { error: 'Escolha um produto.' };
    const pr = price(req.st, p, req.body.coupon); return pr.error ? pr : { p, pr };
  };
  app.post('/api/test/purchase', async (req, res) => {
    const r = prep(req); if (r.error) return res.json(r);
    const st = req.st, uid = String(req.body.user_id || '').trim() || ownerOf(st), { id, items, order } = mkTest(st, r.p, r.pr, uid);
    testStore.set(uid, st.id);
    await notify(st, 'payment_created', order, [{ content: `🧪 **TESTE** — pagamento gerado #${id}: ${order.product_name} — ${brl(order.amount)}` }], { items });
    await notify(st, 'approved', order, [{ content: `🧪 **TESTE** — pagamento aprovado #${id}: ${order.product_name} — ${brl(order.amount)}` }], { items });
    const ok = await deliverOrder(st, id, items);
    res.json({ ok, order: id, ...r.pr, dm: Object.fromEntries(['payment_created', 'approved', 'delivered'].map(e => [e, dmCfg(st, e, items)])) });
  });
  app.post('/api/test/pix', async (req, res) => {
    const r = prep(req); if (r.error) return res.json(r);
    if (!req.st.mp_token) return res.json({ error: 'Loja sem token do Mercado Pago.' });
    const { id, order } = mkTest(req.st, r.p, r.pr, ownerOf(req.st), ' (Pix teste)');
    const pay = await createPix(req.st, order, 'TESTE ' + r.p.name), td = pay?.point_of_interaction?.transaction_data;
    if (!td) return res.json({ error: 'Mercado Pago recusou: ' + (pay?.message || JSON.stringify(pay).slice(0, 200)) });
    run('UPDATE orders SET mp_id=? WHERE id=?', String(pay.id), id);
    res.json({ amount: r.pr.amount, qr: td.qr_code, qr_base64: td.qr_code_base64, order: id });
  });
};
