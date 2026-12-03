const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, AttachmentBuilder, PermissionFlagsBits } = require('discord.js');
const express = require('express'), crypto = require('crypto'), fs = require('fs');
const db = require('./db');
const E = process.env, BASE = (E.BASE_URL || '').replace(/\/$/, ''), DIR = E.DATA_DIR || './data';
const brl = n => 'R$ ' + Number(n || 0).toFixed(2).replace('.', ','), now = () => Date.now(), eph = o => ({ ...o, flags: 64 });
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

// ---------- helpers de dados ----------
const keyTotal = db.prepare('SELECT COUNT(*) FROM product_keys WHERE product_id=?').pluck();
const keyFree = db.prepare('SELECT COUNT(*) FROM product_keys WHERE product_id=? AND order_id IS NULL').pluck();
const getP = id => db.prepare('SELECT * FROM products WHERE id=?').get(id);
const avail = p => keyTotal.get(p.id) > 0 ? keyFree.get(p.id) : p.stock; // -1 = ilimitado
const img = p => !p.image ? null : p.image.startsWith('/') ? BASE + p.image : p.image;
const validCoupon = code => { const c = db.prepare('SELECT * FROM coupons WHERE code=? AND active=1').get(String(code || '').trim().toUpperCase()); return c && (c.uses_left < 0 || c.uses_left > 0) ? c : null; };
function addKeys(pid, text) {
  const ks = String(text).split(/[\n,;|]+/).map(s => s.trim()).filter(Boolean);
  db.transaction(() => ks.forEach(k => db.prepare('INSERT INTO product_keys(product_id,chave) VALUES(?,?)').run(pid, k)))();
  return ks.length;
}
function cartInfo(uid) {
  const items = db.prepare('SELECT c.qty,p.* FROM cart c JOIN products p ON p.id=c.product_id WHERE c.user_id=? AND p.active=1').all(uid);
  const subtotal = +items.reduce((s, i) => s + i.price * i.qty, 0).toFixed(2);
  const code = db.prepare('SELECT code FROM cart_coupon WHERE user_id=?').pluck().get(uid);
  const coupon = code ? validCoupon(code) : null;
  const discount = coupon ? +(subtotal * coupon.percent / 100).toFixed(2) : 0;
  return { items, subtotal, coupon, discount, total: Math.max(0, +(subtotal - discount).toFixed(2)) };
}
function addToCart(uid, pid) {
  const p = getP(pid); if (!p || !p.active) throw new Error('Produto indisponível.');
  const a = avail(p), cur = db.prepare('SELECT qty FROM cart WHERE user_id=? AND product_id=?').pluck().get(uid, pid) || 0;
  if (a === 0 || (a > 0 && cur + 1 > a)) throw new Error('Sem estoque suficiente.');
  db.prepare('INSERT INTO cart(user_id,product_id,qty) VALUES(?,?,1) ON CONFLICT(user_id,product_id) DO UPDATE SET qty=qty+1').run(uid, pid);
  return p;
}
const checkout = db.transaction((uid, uname) => {
  const c = cartInfo(uid); if (!c.items.length) throw new Error('Carrinho vazio.');
  for (const i of c.items) { const a = avail(i); if (a >= 0 && i.qty > a) throw new Error('Estoque insuficiente: ' + i.name); }
  const id = db.prepare('INSERT INTO orders(user_id,username,coupon,subtotal,amount,status,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(uid, uname, c.coupon?.code || null, c.subtotal, c.total, 'pending', now()).lastInsertRowid;
  for (const i of c.items) {
    db.prepare('INSERT INTO order_items(order_id,product_id,name,price,qty) VALUES(?,?,?,?,?)').run(id, i.id, i.name, i.price, i.qty);
    if (keyTotal.get(i.id) > 0) db.prepare('UPDATE product_keys SET order_id=? WHERE id IN (SELECT id FROM product_keys WHERE product_id=? AND order_id IS NULL LIMIT ?)').run(id, i.id, i.qty);
    else if (i.stock >= 0) db.prepare('UPDATE products SET stock=stock-? WHERE id=?').run(i.qty, i.id);
  }
  if (c.coupon && c.coupon.uses_left > 0) db.prepare('UPDATE coupons SET uses_left=uses_left-1 WHERE code=?').run(c.coupon.code);
  db.prepare('DELETE FROM cart WHERE user_id=?').run(uid); db.prepare('DELETE FROM cart_coupon WHERE user_id=?').run(uid);
  return id;
});
const cancelTx = db.transaction(id => {
  const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id); if (!o || o.status !== 'pending') return false;
  db.prepare("UPDATE orders SET status='cancelled' WHERE id=?").run(id);
  for (const i of db.prepare('SELECT * FROM order_items WHERE order_id=?').all(id)) {
    if (keyTotal.get(i.product_id) > 0) db.prepare('UPDATE product_keys SET order_id=NULL WHERE order_id=? AND product_id=?').run(id, i.product_id);
    else db.prepare('UPDATE products SET stock=stock+? WHERE id=? AND stock>=0').run(i.qty, i.product_id);
  }
  if (o.coupon) db.prepare('UPDATE coupons SET uses_left=uses_left+1 WHERE code=? AND uses_left>=0').run(o.coupon);
  return true;
});
async function cancelOrder(id) { const r = cancelTx(id); if (r) refreshOrder(id); return r; }
const getOrder = id => db.prepare('SELECT * FROM orders WHERE id=?').get(id);

// ---------- mensagens do Discord ----------
function productMsg(p) {
  const a = avail(p);
  const e = new EmbedBuilder().setColor(0x5865f2).setTitle(p.name).setDescription(p.description || '—')
    .addFields({ name: '💰 Preço', value: brl(p.price), inline: true }, { name: '📦 Estoque', value: a < 0 ? 'Ilimitado' : a > 0 ? String(a) : '❌ Esgotado', inline: true });
  if (img(p)) e.setImage(img(p));
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('add:' + p.id).setLabel('Adicionar ao carrinho').setEmoji('🛒').setStyle(ButtonStyle.Success).setDisabled(a === 0));
  if (p.demo) row.addComponents(new ButtonBuilder().setCustomId('demo:' + p.id).setLabel('Ver demonstração').setEmoji('👁️').setStyle(ButtonStyle.Secondary));
  row.addComponents(new ButtonBuilder().setCustomId('cart').setLabel('Carrinho').setEmoji('🧾').setStyle(ButtonStyle.Primary));
  return { embeds: [e], components: [row] };
}
function cartMsg(uid, content = '') {
  const c = cartInfo(uid), e = new EmbedBuilder().setColor(0x5865f2).setTitle('🛒 Seu carrinho');
  if (!c.items.length) e.setDescription('Carrinho vazio.');
  else e.setDescription(c.items.map(i => `**${i.qty}x** ${i.name} — ${brl(i.price * i.qty)}`).join('\n')).addFields(
    { name: 'Subtotal', value: brl(c.subtotal), inline: true },
    { name: 'Cupom', value: c.coupon ? `${c.coupon.code} (-${c.coupon.percent}%) = -${brl(c.discount)}` : 'Nenhum', inline: true },
    { name: 'Total', value: '**' + brl(c.total) + '**', inline: true });
  const off = !c.items.length;
  const rows = [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('cupom').setLabel('Cupom').setEmoji('🎟️').setStyle(ButtonStyle.Secondary).setDisabled(off),
    new ButtonBuilder().setCustomId('pay').setLabel('Pagar PIX').setEmoji('💳').setStyle(ButtonStyle.Success).setDisabled(off),
    new ButtonBuilder().setCustomId('clear').setLabel('Limpar').setEmoji('🗑️').setStyle(ButtonStyle.Danger).setDisabled(off))];
  if (!off) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('rm').setPlaceholder('Remover item...')
    .addOptions(c.items.slice(0, 25).map(i => ({ label: i.name.slice(0, 100), value: String(i.id) })))));
  return { content, embeds: [e], components: rows, files: [] };
}
async function postProduct(chId, pid) {
  const p = getP(pid); if (!p) return false;
  try { const ch = await client.channels.fetch(chId); const m = await ch.send(productMsg(p)); db.prepare('INSERT INTO panels VALUES(?,?,?)').run(m.id, ch.id, pid); return true; } catch (e) { console.log('postProduct', e.message); return false; }
}
async function postCategory(chId, cid) {
  const cat = db.prepare('SELECT * FROM categories WHERE id=?').get(cid); if (!cat) return false;
  const ps = db.prepare('SELECT * FROM products WHERE category_id=? AND active=1').all(cid).slice(0, 25); if (!ps.length) return false;
  const e = new EmbedBuilder().setColor(0x5865f2).setTitle(`${cat.emoji || '📦'} ${cat.name}`).setDescription('Escolha um produto no menu abaixo.\n\n' +
    ps.map(p => { const a = avail(p); return `**${p.name}** — ${brl(p.price)} — ${a < 0 ? '∞' : a > 0 ? a + ' em estoque' : 'esgotado'}`; }).join('\n'));
  const sel = new StringSelectMenuBuilder().setCustomId('pick').setPlaceholder('Selecione um produto')
    .addOptions(ps.map(p => ({ label: p.name.slice(0, 100), description: brl(p.price), value: String(p.id) })));
  try {
    const ch = await client.channels.fetch(chId);
    await ch.send({ embeds: [e], components: [new ActionRowBuilder().addComponents(sel),
      new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('cart').setLabel('Carrinho').setEmoji('🧾').setStyle(ButtonStyle.Primary))] });
    return true;
  } catch (e) { console.log('postCategory', e.message); return false; }
}
async function refreshPanels(pid) {
  const p = getP(pid); if (!p) return;
  for (const r of db.prepare('SELECT * FROM panels WHERE product_id=?').all(pid)) {
    try { const ch = await client.channels.fetch(r.channel_id); const m = await ch.messages.fetch(r.message_id); await m.edit(productMsg(p)); }
    catch { db.prepare('DELETE FROM panels WHERE message_id=?').run(r.message_id); }
  }
}
const refreshOrder = id => db.prepare('SELECT DISTINCT product_id FROM order_items WHERE order_id=?').all(id).forEach(r => refreshPanels(r.product_id));

// ---------- entrega ----------
async function deliver(id) {
  const o = getOrder(id); if (!o) return false; let txt = '';
  for (const i of db.prepare('SELECT * FROM order_items WHERE order_id=?').all(id)) {
    const p = getP(i.product_id), ks = db.prepare('SELECT chave FROM product_keys WHERE order_id=? AND product_id=?').all(id, i.product_id).map(k => k.chave);
    txt += `**${i.name}** x${i.qty}\n` + (p?.content ? p.content + '\n' : '') + (ks.length ? ks.map(k => '`' + k + '`').join('\n') + '\n' : '') + '\n';
  }
  try {
    const u = await client.users.fetch(o.user_id);
    const e = new EmbedBuilder().setColor(0x2ecc71).setTitle(`✅ Pedido #${id} entregue`).setDescription(txt.slice(0, 4000) || '—');
    await u.send(txt.length > 3900 ? { content: `✅ Pedido #${id}`, files: [new AttachmentBuilder(Buffer.from(txt.replace(/[*`]/g, '')), { name: `pedido-${id}.txt` })] } : { embeds: [e] });
    db.prepare('UPDATE orders SET delivered=1 WHERE id=?').run(id); return true;
  } catch { return false; }
}
async function markPaid(id) {
  const r = db.prepare("UPDATE orders SET status='paid',paid_at=? WHERE id=? AND status='pending'").run(now(), id);
  if (!r.changes) return false; await deliver(id); return true;
}

// ---------- Mercado Pago ----------
async function mp(path, opt = {}) {
  const r = await fetch('https://api.mercadopago.com' + path, { ...opt, headers: { Authorization: 'Bearer ' + E.MP_ACCESS_TOKEN, 'Content-Type': 'application/json', ...opt.headers } });
  const j = await r.json(); if (!r.ok) throw new Error(j.message || 'Erro Mercado Pago'); return j;
}
const createPix = o => mp('/v1/payments', { method: 'POST', headers: { 'X-Idempotency-Key': 'order-' + o.id }, body: JSON.stringify({
  transaction_amount: o.amount, description: 'Pedido #' + o.id, payment_method_id: 'pix', external_reference: String(o.id),
  ...(BASE.startsWith('https') ? { notification_url: BASE + '/webhook/mp' } : {}),
  date_of_expiration: new Date(now() + 30 * 60000).toISOString().replace('Z', '+00:00'),
  payer: { email: `cliente${o.user_id}@email.com` } }) });
async function checkPayment(o) {
  const p = await mp('/v1/payments/' + o.mp_id);
  if (p.status === 'approved' && p.transaction_amount >= o.amount) return markPaid(o.id);
  return false;
}
setInterval(async () => {
  for (const o of db.prepare("SELECT * FROM orders WHERE status='pending'").all()) {
    try {
      if (o.mp_id && await checkPayment(o)) continue;
      if (now() - o.created_at > 35 * 60000) await cancelOrder(o.id);
    } catch (e) { console.log('poll', e.message); }
  }
}, 30000);

// ---------- comandos ----------
const prodOpt = o => o.setName('produto').setDescription('Produto').setAutocomplete(true).setRequired(true);
const A = PermissionFlagsBits.Administrator;
const commands = [
  new SlashCommandBuilder().setName('painel').setDescription('Posta o painel de um produto').addIntegerOption(prodOpt).addChannelOption(o => o.setName('canal').setDescription('Canal (padrão: atual)')),
  new SlashCommandBuilder().setName('painel_categoria').setDescription('Posta o painel de uma categoria').addIntegerOption(o => o.setName('categoria').setDescription('Categoria').setAutocomplete(true).setRequired(true)).addChannelOption(o => o.setName('canal').setDescription('Canal')),
  new SlashCommandBuilder().setName('chave_add').setDescription('Adiciona chaves/tokens ao produto').addIntegerOption(prodOpt).addStringOption(o => o.setName('chaves').setDescription('Separe por vírgula, | ou quebra de linha').setRequired(true)),
  new SlashCommandBuilder().setName('estoque').setDescription('Mostra o estoque de um produto').addIntegerOption(prodOpt),
  new SlashCommandBuilder().setName('vendas').setDescription('Resumo de vendas'),
  new SlashCommandBuilder().setName('entregar').setDescription('Reenvia a entrega de um pedido').addIntegerOption(o => o.setName('pedido').setDescription('Nº do pedido').setRequired(true)),
].map(c => c.setDefaultMemberPermissions(A).toJSON());

client.once('ready', async () => {
  console.log('Bot online:', client.user.tag);
  try { await new REST().setToken(E.DISCORD_TOKEN).put(E.GUILD_ID ? Routes.applicationGuildCommands(E.CLIENT_ID, E.GUILD_ID) : Routes.applicationCommands(E.CLIENT_ID), { body: commands }); }
  catch (e) { console.log('Registro de comandos falhou:', e.message); }
});

client.on('interactionCreate', async i => {
  try {
    const uid = i.user.id;
    if (i.isAutocomplete()) {
      const f = i.options.getFocused(true), v = String(f.value).toLowerCase();
      const rows = db.prepare(f.name === 'categoria' ? 'SELECT id,name FROM categories' : 'SELECT id,name FROM products').all();
      return i.respond(rows.filter(r => r.name.toLowerCase().includes(v)).slice(0, 25).map(r => ({ name: `#${r.id} ${r.name}`.slice(0, 100), value: r.id })));
    }
    if (i.isChatInputCommand()) {
      if (E.OWNER_ID && uid !== E.OWNER_ID) return i.reply(eph({ content: 'Sem permissão.' }));
      const n = i.commandName, ch = i.options.getChannel?.('canal')?.id || i.channelId;
      if (n === 'painel') { const ok = await postProduct(ch, i.options.getInteger('produto')); return i.reply(eph({ content: ok ? '✅ Postado' : '❌ Erro (produto/canal/permissão)' })); }
      if (n === 'painel_categoria') { const ok = await postCategory(ch, i.options.getInteger('categoria')); return i.reply(eph({ content: ok ? '✅ Postado' : '❌ Erro (categoria sem produtos/canal/permissão)' })); }
      if (n === 'chave_add') {
        const pid = i.options.getInteger('produto'); if (!getP(pid)) return i.reply(eph({ content: 'Produto não existe.' }));
        const c = addKeys(pid, i.options.getString('chaves')); refreshPanels(pid);
        return i.reply(eph({ content: `✅ ${c} chave(s) adicionada(s). Estoque: ${avail(getP(pid))}` }));
      }
      if (n === 'estoque') { const p = getP(i.options.getInteger('produto')); if (!p) return i.reply(eph({ content: 'Produto não existe.' }));
        return i.reply(eph({ content: `**${p.name}**\nEstoque: ${avail(p) < 0 ? 'ilimitado' : avail(p)}\nChaves livres: ${keyFree.get(p.id)} / ${keyTotal.get(p.id)}` })); }
      if (n === 'vendas') { const s = db.prepare("SELECT COALESCE(SUM(amount),0) t,COUNT(*) c FROM orders WHERE status='paid'").get();
        return i.reply(eph({ content: `💰 Total: ${brl(s.t)} — ${s.c} venda(s)` })); }
      if (n === 'entregar') { const ok = await deliver(i.options.getInteger('pedido')); return i.reply(eph({ content: ok ? '✅ Reenviado' : '❌ DM fechada ou pedido inexistente' })); }
    }
    if (i.isButton()) {
      const [k, arg] = i.customId.split(':');
      if (k === 'add') { const p = addToCart(uid, +arg); refreshPanels(p.id); return i.reply(eph(cartMsg(uid, `✅ **${p.name}** adicionado.`))); }
      if (k === 'demo') { const p = getP(+arg); return i.reply(eph({ embeds: [new EmbedBuilder().setColor(0xf1c40f).setTitle('👁️ Demonstração — ' + p.name).setDescription(String(p.demo || '—').slice(0, 4000))] })); }
      if (k === 'cart') return i.reply(eph(cartMsg(uid)));
      if (k === 'cupom') return i.showModal(new ModalBuilder().setCustomId('cupom_modal').setTitle('Cupom de desconto').addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('code').setLabel('Código do cupom').setStyle(TextInputStyle.Short).setRequired(true))));
      if (k === 'clear') { db.prepare('DELETE FROM cart WHERE user_id=?').run(uid); db.prepare('DELETE FROM cart_coupon WHERE user_id=?').run(uid); return i.update(cartMsg(uid)); }
      if (k === 'pay') {
        await i.deferUpdate();
        const oid = checkout(uid, i.user.username); refreshOrder(oid); const o = getOrder(oid);
        if (o.amount <= 0) { await markPaid(oid); return i.editReply({ content: `✅ Pedido #${oid} aprovado! Entrega enviada por DM.`, embeds: [], components: [], files: [] }); }
        let pix; try { pix = await createPix(o); } catch (e) { await cancelOrder(oid); throw new Error('Não foi possível gerar o PIX: ' + e.message); }
        db.prepare('UPDATE orders SET mp_id=? WHERE id=?').run(String(pix.id), oid);
        const td = pix.point_of_interaction.transaction_data;
        const e = new EmbedBuilder().setColor(0x2ecc71).setTitle(`💳 Pedido #${oid} — ${brl(o.amount)}`)
          .setDescription('Escaneie o QR ou use o **copia e cola** abaixo. Expira em 30 min. A entrega chega por DM.\n```' + td.qr_code + '```').setImage('attachment://qr.png');
        return i.editReply({ content: '', embeds: [e], files: [new AttachmentBuilder(Buffer.from(td.qr_code_base64, 'base64'), { name: 'qr.png' })], components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('chk:' + oid).setLabel('Já paguei').setEmoji('✅').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId('cancel:' + oid).setLabel('Cancelar').setStyle(ButtonStyle.Danger))] });
      }
      if (k === 'chk') { await i.deferReply({ flags: 64 }); const o = getOrder(+arg);
        if (!o || o.user_id !== uid) return i.editReply('Pedido não encontrado.');
        if (o.status === 'paid') return i.editReply('✅ Já pago e entregue.');
        if (o.mp_id) await checkPayment(o);
        return i.editReply(getOrder(o.id).status === 'paid' ? '✅ Pagamento confirmado! Veja sua DM.' : '⏳ Ainda não identificamos o pagamento. Aguarde alguns segundos.'); }
      if (k === 'cancel') { const o = getOrder(+arg); if (!o || o.user_id !== uid) return i.reply(eph({ content: 'Pedido não encontrado.' }));
        await cancelOrder(o.id); return i.update({ content: '❌ Pedido cancelado.', embeds: [], components: [], files: [] }); }
    }
    if (i.isStringSelectMenu()) {
      if (i.customId === 'pick') { const p = getP(+i.values[0]); if (!p) throw new Error('Produto não existe.'); return i.reply(eph(productMsg(p))); }
      if (i.customId === 'rm') { db.prepare('DELETE FROM cart WHERE user_id=? AND product_id=?').run(uid, +i.values[0]); return i.update(cartMsg(uid)); }
    }
    if (i.isModalSubmit() && i.customId === 'cupom_modal') {
      const code = i.fields.getTextInputValue('code').trim().toUpperCase(), c = validCoupon(code);
      if (!c) return i.reply(eph({ content: '❌ Cupom inválido ou esgotado.' }));
      db.prepare('INSERT OR REPLACE INTO cart_coupon VALUES(?,?)').run(uid, c.code);
      const m = cartMsg(uid, `🎟️ Cupom **${c.code}** aplicado!`);
      return i.isFromMessage() ? i.update(m) : i.reply(eph(m));
    }
  } catch (e) {
    console.error(e); const m = eph({ content: '❌ ' + e.message });
    try { i.deferred || i.replied ? await i.followUp(m) : await i.reply(m); } catch {}
  }
});

// ---------- site / API ----------
const app = express();
app.use(express.json({ limit: '8mb' }));
app.use('/uploads', express.static(DIR + '/uploads'));
app.get('/health', (_, res) => res.send('ok'));
app.post('/webhook/mp', async (req, res) => {
  res.sendStatus(200);
  try {
    const id = req.body?.data?.id || req.query.id || req.query['data.id']; if (!id) return;
    const p = await mp('/v1/payments/' + id), o = p.external_reference && getOrder(+p.external_reference);
    if (o && p.status === 'approved' && p.transaction_amount >= o.amount) await markPaid(o.id);
  } catch (e) { console.log('webhook', e.message); }
});
const SEC = E.SESSION_SECRET || 'dev-secret', sign = x => crypto.createHmac('sha256', SEC).update(x).digest('hex');
const mkToken = () => { const e = String(now() + 6048e5); return e + '.' + sign(e); };
const okToken = t => { const [e, s] = String(t || '').split('.'); return !!(e && s && s.length === 64 && +e > now() && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(sign(e)))); };
const fails = new Map();
app.post('/api/login', (req, res) => {
  const f = fails.get(req.ip) || { n: 0, t: now() }; if (now() - f.t > 9e5) { f.n = 0; f.t = now(); }
  if (f.n >= 10) return res.status(429).json({ error: 'Muitas tentativas' });
  if (E.ADMIN_PASSWORD && req.body.password === E.ADMIN_PASSWORD) { fails.delete(req.ip); return res.json({ token: mkToken() }); }
  f.n++; fails.set(req.ip, f); res.status(401).json({ error: 'Senha errada' });
});
app.use('/api', (req, res, next) => okToken((req.headers.authorization || '').slice(7)) ? next() : res.status(401).json({ error: 'auth' }));
const r = (m, p, f) => app[m]('/api' + p, async (req, res) => { try { res.json((await f(req, res)) ?? { ok: true }); } catch (e) { res.status(400).json({ error: e.message }); } });
const pf = b => ({ name: String(b.name || '').trim(), description: b.description || '', price: +b.price || 0, image: b.image || '', content: b.content || '', demo: b.demo || '',
  stock: (b.stock === '' || b.stock == null) ? -1 : parseInt(b.stock), category_id: b.category_id ? +b.category_id : null, active: (b.active === false || b.active === 0 || b.active === '0') ? 0 : 1 });
const PCOLS = 'name,description,price,image,content,demo,stock,category_id,active';

r('get', '/stats', () => {
  const s = (w, a = []) => db.prepare(`SELECT COALESCE(SUM(amount),0) FROM orders WHERE status='paid' ${w}`).pluck().get(...a);
  const off = 3 * 36e5, d0 = Math.floor((now() - off) / 864e5) * 864e5 + off, c = st => db.prepare('SELECT COUNT(*) FROM orders WHERE status=?').pluck().get(st);
  return { total: s(''), hoje: s('AND paid_at>=?', [d0]), mes: s('AND paid_at>=?', [now() - 30 * 864e5]), vendas: c('paid'), pendentes: c('pending'),
    clientes: db.prepare("SELECT COUNT(DISTINCT user_id) FROM orders WHERE status='paid'").pluck().get() };
});
r('post', '/upload', req => {
  const m = /^data:image\/(png|jpe?g|webp|gif);base64,(.+)$/.exec(req.body.data || ''); if (!m) throw new Error('Imagem inválida');
  const name = crypto.randomBytes(8).toString('hex') + '.' + m[1].replace('jpeg', 'jpg'); fs.writeFileSync(DIR + '/uploads/' + name, Buffer.from(m[2], 'base64'));
  return { url: '/uploads/' + name };
});
// categorias
r('get', '/categories', () => db.prepare('SELECT c.*,(SELECT COUNT(*) FROM products WHERE category_id=c.id) n FROM categories c ORDER BY id').all());
r('post', '/categories', req => { if (!req.body.name) throw new Error('Nome obrigatório'); return { id: db.prepare('INSERT INTO categories(name,emoji) VALUES(?,?)').run(req.body.name, req.body.emoji || '📦').lastInsertRowid }; });
r('put', '/categories/:id', req => db.prepare('UPDATE categories SET name=?,emoji=? WHERE id=?').run(req.body.name, req.body.emoji || '📦', req.params.id));
r('delete', '/categories/:id', req => { db.prepare('UPDATE products SET category_id=NULL WHERE category_id=?').run(req.params.id); db.prepare('DELETE FROM categories WHERE id=?').run(req.params.id); });
// produtos
r('get', '/products', () => db.prepare('SELECT p.*,c.name cat FROM products p LEFT JOIN categories c ON c.id=p.category_id ORDER BY p.id DESC').all()
  .map(p => ({ ...p, avail: avail(p), keys: keyTotal.get(p.id), keys_free: keyFree.get(p.id) })));
r('post', '/products', req => { const d = pf(req.body); if (!d.name) throw new Error('Nome obrigatório');
  return { id: db.prepare(`INSERT INTO products(${PCOLS}) VALUES(@name,@description,@price,@image,@content,@demo,@stock,@category_id,@active)`).run(d).lastInsertRowid }; });
r('put', '/products/:id', req => { const d = pf(req.body); if (!d.name) throw new Error('Nome obrigatório');
  db.prepare('UPDATE products SET name=@name,description=@description,price=@price,image=@image,content=@content,demo=@demo,stock=@stock,category_id=@category_id,active=@active WHERE id=@id').run({ ...d, id: +req.params.id });
  refreshPanels(+req.params.id); return { id: +req.params.id }; });
r('delete', '/products/:id', req => { const id = +req.params.id; db.prepare('DELETE FROM products WHERE id=?').run(id); db.prepare('DELETE FROM product_keys WHERE product_id=? AND order_id IS NULL').run(id); db.prepare('DELETE FROM cart WHERE product_id=?').run(id); });
// chaves
r('get', '/products/:id/keys', req => db.prepare('SELECT id,chave,order_id FROM product_keys WHERE product_id=? ORDER BY id DESC LIMIT 500').all(req.params.id));
r('post', '/products/:id/keys', req => { const n = addKeys(+req.params.id, req.body.keys || ''); refreshPanels(+req.params.id); return { added: n }; });
r('delete', '/keys/:id', req => { const k = db.prepare('SELECT product_id FROM product_keys WHERE id=? AND order_id IS NULL').get(req.params.id);
  db.prepare('DELETE FROM product_keys WHERE id=? AND order_id IS NULL').run(req.params.id); if (k) refreshPanels(k.product_id); });
// cupons
r('get', '/coupons', () => db.prepare('SELECT * FROM coupons').all());
r('post', '/coupons', req => { const code = String(req.body.code || '').trim().toUpperCase(), pc = +req.body.percent; if (!code || !(pc > 0 && pc <= 100)) throw new Error('Código e % (1-100) obrigatórios');
  db.prepare('INSERT OR REPLACE INTO coupons(code,percent,uses_left,active) VALUES(?,?,?,1)').run(code, pc, req.body.uses === '' || req.body.uses == null ? -1 : parseInt(req.body.uses)); });
r('delete', '/coupons/:code', req => db.prepare('DELETE FROM coupons WHERE code=?').run(req.params.code));
// pedidos / clientes
r('get', '/orders', () => db.prepare("SELECT o.*,(SELECT group_concat(qty||'x '||name,', ') FROM order_items WHERE order_id=o.id) items FROM orders o ORDER BY id DESC LIMIT 300").all());
r('post', '/orders/:id/approve', async req => { await markPaid(+req.params.id); });
r('post', '/orders/:id/cancel', async req => ({ ok: await cancelOrder(+req.params.id) }));
r('post', '/orders/:id/resend', async req => ({ ok: await deliver(+req.params.id) }));
r('get', '/customers', () => db.prepare("SELECT user_id,MAX(username) username,COUNT(*) compras,SUM(amount) total,MAX(paid_at) ultima FROM orders WHERE status='paid' GROUP BY user_id ORDER BY total DESC").all());
// discord
r('post', '/panel/post', async req => {
  const { channelId, productId, categoryId } = req.body; if (!channelId) throw new Error('Informe o ID do canal');
  const ok = productId ? await postProduct(String(channelId).trim(), +productId) : await postCategory(String(channelId).trim(), +categoryId);
  if (!ok) throw new Error('Falha ao postar (confira o ID do canal, permissões do bot e se a categoria tem produtos)');
});
r('post', '/demo-seed', () => {
  let c = db.prepare("SELECT id FROM categories WHERE name='Demonstração'").pluck().get();
  if (!c) c = db.prepare("INSERT INTO categories(name,emoji) VALUES('Demonstração','🧪')").run().lastInsertRowid;
  const id = db.prepare(`INSERT INTO products(${PCOLS}) VALUES(?,?,?,?,?,?,?,?,1)`).run('Produto Demonstração', 'Exemplo de como seu produto aparece no painel: imagem, descrição, preço e estoque.', 9.9,
    'https://placehold.co/600x300/5865f2/ffffff.png?text=Produto+Demo', 'Obrigado pela compra! Sua chave está abaixo.', 'Aqui vai o preview/demonstração do produto (texto, link de vídeo, print...).', -1, c).lastInsertRowid;
  addKeys(id, 'DEMO-AAAA-1111,DEMO-BBBB-2222,DEMO-CCCC-3333'); return { id };
});
app.use(express.static(__dirname + '/public'));
app.listen(E.PORT || 3000, () => console.log('Site na porta', E.PORT || 3000));
if (E.DISCORD_TOKEN) client.login(E.DISCORD_TOKEN); else console.log('⚠️ DISCORD_TOKEN ausente: só o site está rodando.');
