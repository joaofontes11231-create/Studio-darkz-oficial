const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, AttachmentBuilder, PermissionFlagsBits, ChannelType } = require('discord.js');
const QRCode = require('qrcode');
const express = require('express'), crypto = require('crypto'), fs = require('fs');
const db = require('./db');
const E = process.env, BASE = (E.BASE_URL || '').replace(/\/$/, ''), DIR = db.dir;
const brl = n => 'R$ ' + Number(n || 0).toFixed(2).replace('.', ','), now = () => Date.now(), eph = o => ({ ...o, flags: 64 });
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

// ---------- helpers de dados ----------
const keyTotal = db.prepare('SELECT COUNT(*) FROM product_keys WHERE product_id=?').pluck();
const keyFree = db.prepare('SELECT COUNT(*) FROM product_keys WHERE product_id=? AND order_id IS NULL').pluck();
const getP = id => db.prepare('SELECT * FROM products WHERE id=?').get(id);
const avail = p => keyTotal.get(p.id) > 0 ? keyFree.get(p.id) : p.stock; // -1 = ilimitado
const img = p => !p.image ? null : p.image.startsWith('/') ? BASE + p.image : p.image;
const absUrl = u => String(u).startsWith('/') ? BASE + u : u;
const need = (c, m) => { if (!c) throw new Error(m); };
const norm = s => String(s ?? '').replace(/\r\n/g, '\n').replace(/\\n/g, '\n');
const snow = s => /^\d{15,22}$/.test(String(s || '').trim());
const hex = c => !c || /^#[0-9a-fA-F]{6}$/.test(c);
const okUrl = u => !u || /^(https?:\/\/|\/uploads\/)/.test(u);
const clip = (t, n) => { t = String(t || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const getStore = id => db.prepare('SELECT * FROM stores WHERE id=?').get(id);
const storeOf = gid => (gid && db.prepare('SELECT * FROM stores WHERE guild_id=?').get(gid)) || db.prepare("SELECT * FROM stores WHERE guild_id='' ORDER BY id LIMIT 1").get();
const storeOn = s => { const ex = s && (s.expires_at ?? s.license_until); return !!s && s.status === 'active' && (!ex || ex > now()); };
const hashPw = p => { const salt = crypto.randomBytes(16).toString('hex'); return 'scrypt$' + salt + '$' + crypto.scryptSync(String(p), salt, 32).toString('hex'); };
const chkPw = (p, h) => { const [k, salt, hx] = String(h || '').split('$'); if (k !== 'scrypt' || !salt || !hx) return false; const a = crypto.scryptSync(String(p ?? ''), salt, 32), b = Buffer.from(hx, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const isStaff = (s, uid) => !!uid && (uid === E.OWNER_ID || String(s?.staff_ids || '').split(/[\s,;]+/).includes(uid));
const col = s => parseInt(String(s?.color || '#D4AF37').replace('#', ''), 16) || 0xD4AF37;
const EVN = { cart: 'Pagamento gerado', approved: 'Aprovado', delivered: 'Entrega', support: 'Suporte/Ticket' };
const DM0 = { cart: { on: true, buyer: false, owner: true, staff: false, role: '' }, approved: { on: true, buyer: true, owner: true, staff: false, role: '' },
  delivered: { on: true, buyer: true, owner: false, staff: false, role: '' }, support: { on: true, buyer: false, owner: true, staff: true, role: '' } };
const dmCfg = s => { let j = {}; try { j = JSON.parse(s?.dm_json || '{}'); } catch {} const o = {}; for (const k in DM0) o[k] = { ...DM0[k], ...(j[k] || {}) }; return o; };
const TESTPIX = '00020126580014BR.GOV.BCB.PIX0136TESTE-0000-0000-0000-000000000000520400005303986540410.005802BR5913VERTICE STORE6009SAO PAULO62070503***6304TEST';
function validCoupon(sid, code, uid, items) {
  const c = db.prepare('SELECT * FROM cupons WHERE store_id=? AND code=? AND active=1').get(sid, String(code || '').trim().toUpperCase());
  if (!c || c.uses_left === 0) return { err: 'Cupom inválido ou esgotado.' };
  if (c.once_per_user && uid && db.prepare('SELECT 1 FROM coupon_uses WHERE coupon_id=? AND user_id=?').get(c.id, uid)) return { err: 'Você já usou este cupom.' };
  c.ids = db.prepare('SELECT product_id FROM coupon_products WHERE coupon_id=?').pluck().all(c.id);
  if (items && c.ids.length && !items.some(i => c.ids.includes(i.id))) return { err: 'Este cupom não vale para os itens do carrinho.' };
  return { c };
}
function addKeys(pid, text) {
  const ks = String(text).split(/[\n,;|]+/).map(s => s.trim()).filter(Boolean);
  db.transaction(() => ks.forEach(k => db.prepare('INSERT INTO product_keys(product_id,chave) VALUES(?,?)').run(pid, k)))();
  return ks.length;
}
function cartInfo(uid) {
  const items = db.prepare('SELECT c.qty,p.* FROM cart c JOIN products p ON p.id=c.product_id WHERE c.user_id=? AND p.active=1').all(uid);
  const sid = items[0]?.store_id || 1, subtotal = +items.reduce((s, i) => s + i.price * i.qty, 0).toFixed(2);
  const code = db.prepare('SELECT code FROM cart_coupon WHERE user_id=?').pluck().get(uid);
  let coupon = null, discount = 0;
  if (code) { const v = validCoupon(sid, code, uid, items); if (v.c) { coupon = v.c; const base = items.filter(i => !coupon.ids.length || coupon.ids.includes(i.id)).reduce((s, i) => s + i.price * i.qty, 0); discount = +(base * coupon.percent / 100).toFixed(2); } }
  return { items, sid, subtotal, coupon, discount, total: Math.max(0, +(subtotal - discount).toFixed(2)) };
}
function addToCart(uid, pid) {
  const p = getP(pid); if (!p || !p.active) throw new Error('Produto indisponível.');
  if (!storeOn(getStore(p.store_id))) throw new Error('Esta loja está indisponível no momento.');
  db.prepare('DELETE FROM cart WHERE user_id=? AND product_id IN (SELECT id FROM products WHERE store_id<>?)').run(uid, p.store_id);
  const a = avail(p), cur = db.prepare('SELECT qty FROM cart WHERE user_id=? AND product_id=?').pluck().get(uid, pid) || 0;
  if (a === 0 || (a > 0 && cur + 1 > a)) throw new Error('Sem estoque suficiente.');
  db.prepare('INSERT INTO cart(user_id,product_id,qty) VALUES(?,?,1) ON CONFLICT(user_id,product_id) DO UPDATE SET qty=qty+1').run(uid, pid);
  return p;
}
const checkout = db.transaction((uid, uname) => {
  const c = cartInfo(uid); if (!c.items.length) throw new Error('Carrinho vazio.');
  if (!storeOn(getStore(c.sid))) throw new Error('Loja indisponível.');
  for (const i of c.items) { const a = avail(i); if (a >= 0 && i.qty > a) throw new Error('Estoque insuficiente: ' + i.name); }
  const id = db.prepare('INSERT INTO orders(user_id,username,store_id,coupon,coupon_id,subtotal,amount,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(uid, uname, c.sid, c.coupon?.code || null, c.coupon?.id || null, c.subtotal, c.total, 'pending', now()).lastInsertRowid;
  for (const i of c.items) {
    db.prepare('INSERT INTO order_items(order_id,product_id,name,price,qty,cost) VALUES(?,?,?,?,?,?)').run(id, i.id, i.name, i.price, i.qty, i.cost || 0);
    if (keyTotal.get(i.id) > 0) db.prepare('UPDATE product_keys SET order_id=? WHERE id IN (SELECT id FROM product_keys WHERE product_id=? AND order_id IS NULL LIMIT ?)').run(id, i.id, i.qty);
    else if (i.stock >= 0) db.prepare('UPDATE products SET stock=stock-? WHERE id=?').run(i.qty, i.id);
  }
  if (c.coupon) { if (c.coupon.uses_left > 0) db.prepare('UPDATE cupons SET uses_left=uses_left-1 WHERE id=?').run(c.coupon.id); db.prepare('INSERT INTO coupon_uses VALUES(?,?,?)').run(c.coupon.id, uid, id); }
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
  if (o.coupon_id) { db.prepare('UPDATE cupons SET uses_left=uses_left+1 WHERE id=? AND uses_left>=0').run(o.coupon_id); db.prepare('DELETE FROM coupon_uses WHERE order_id=?').run(id); }
  return true;
});
async function cancelOrder(id) { const r = cancelTx(id); if (r) refreshOrder(id); return r; }
const getOrder = id => db.prepare('SELECT * FROM orders WHERE id=?').get(id);

// ---------- mensagens do Discord ----------
function productMsg(p) {
  const a = avail(p), st = getStore(p.store_id), d = String(p.description || '—'), long = d.length > 3800;
  const e = new EmbedBuilder().setColor(col(st)).setTitle(clip(p.name, 256)).setDescription(long ? d.slice(0, 3790) + '…' : d)
    .addFields({ name: '💰 Preço', value: brl(p.price), inline: true }, { name: '📦 Estoque', value: a < 0 ? 'Ilimitado' : a > 0 ? String(a) : '❌ Esgotado', inline: true });
  if (img(p)) e.setImage(img(p));
  if (st?.footer || st?.name) e.setFooter({ text: clip(st.footer || st.name, 2048) });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('buy:' + p.id).setLabel('Comprar').setEmoji('🛒').setStyle(ButtonStyle.Success).setDisabled(a === 0));
  if (p.demo) row.addComponents(new ButtonBuilder().setCustomId('demo:' + p.id).setLabel('Ver demonstração').setEmoji('👁️').setStyle(ButtonStyle.Secondary));
  if (long) row.addComponents(new ButtonBuilder().setCustomId('desc:' + p.id).setLabel('Ler descrição completa').setEmoji('📄').setStyle(ButtonStyle.Secondary));
  row.addComponents(new ButtonBuilder().setCustomId('cart').setLabel('Carrinho').setEmoji('🧾').setStyle(ButtonStyle.Primary));
  return { embeds: [e], components: [row] };
}
function cartMsg(uid, content = '') {
  const c = cartInfo(uid), st = getStore(c.sid), e = new EmbedBuilder().setColor(col(st)).setTitle('🛒 Seu carrinho');
  if (!c.items.length) e.setDescription('Carrinho vazio.');
  else e.setDescription(clip(c.items.map(i => `**${i.qty}x** ${i.name} — ${brl(i.price * i.qty)}`).join('\n'), 4000)).addFields(
    { name: 'Subtotal', value: brl(c.subtotal), inline: true },
    { name: 'Cupom', value: c.coupon ? `${c.coupon.code} (-${c.coupon.percent}%${c.coupon.ids.length ? ' nos itens elegíveis' : ''}) = -${brl(c.discount)}` : 'Nenhum', inline: true },
    { name: 'Total', value: '**' + brl(c.total) + '**', inline: true });
  const off = !c.items.length;
  const rows = [new ActionRowBuilder().addComponents(
    c.coupon ? new ButtonBuilder().setCustomId('cupom_rm').setLabel('Remover cupom').setEmoji('❌').setStyle(ButtonStyle.Secondary)
      : new ButtonBuilder().setCustomId('cupom').setLabel('Cupom').setEmoji('🎟️').setStyle(ButtonStyle.Secondary).setDisabled(off),
    new ButtonBuilder().setCustomId('pay').setLabel('Pagar PIX').setEmoji('💳').setStyle(ButtonStyle.Success).setDisabled(off),
    new ButtonBuilder().setCustomId('clear').setLabel('Limpar').setEmoji('🗑️').setStyle(ButtonStyle.Danger).setDisabled(off))];
  if (!off) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('rm').setPlaceholder('Remover item...')
    .addOptions(c.items.slice(0, 25).map(i => ({ label: clip(i.name, 100), value: String(i.id) })))));
  return { content, embeds: [e], components: rows, files: [] };
}
const pixRows = oid => [new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId('copy:' + oid).setLabel('Copiar Pix').setEmoji('📋').setStyle(ButtonStyle.Primary),
  new ButtonBuilder().setCustomId('chk:' + oid).setLabel('Já paguei').setEmoji('✅').setStyle(ButtonStyle.Success),
  new ButtonBuilder().setCustomId('cancel:' + oid).setLabel('Cancelar').setStyle(ButtonStyle.Danger))];
const pixMsg = (st, oid, amount, code, qr, rows, test) => ({
  content: test ? '🧪 **TESTE** — nenhuma cobrança será feita.' : '',
  embeds: [new EmbedBuilder().setColor(col(st)).setTitle(`💳 Pedido #${oid} — ${brl(amount)}`)
    .setDescription('Escaneie o **QR Code** ou use o **Pix Copia e Cola** (expira em 30 min).\nToque em **📋 Copiar Pix** para receber o código sozinho e copiar com 1 toque.\n```' + code + '```').setImage('attachment://qr.png')],
  files: [new AttachmentBuilder(qr, { name: 'qr.png' })], components: rows });
async function postProduct(chId, pid) {
  const p = getP(pid); if (!p) return false;
  try { const ch = await client.channels.fetch(chId); const m = await ch.send(productMsg(p)); db.prepare('INSERT INTO panels VALUES(?,?,?)').run(m.id, ch.id, pid); return true; } catch (e) { console.log('postProduct', e.message); return false; }
}
async function postCategory(chId, cid) {
  const cat = db.prepare('SELECT * FROM categories WHERE id=?').get(cid); if (!cat) return false;
  const ps = db.prepare('SELECT * FROM products WHERE category_id=? AND active=1').all(cid).slice(0, 25); if (!ps.length) return false;
  const e = new EmbedBuilder().setColor(0xD4AF37).setTitle(`${cat.emoji || '📦'} ${cat.name}`).setDescription('Escolha um produto no menu abaixo.\n\n' +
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
function showcaseMsg(sc) {
  const st = getStore(sc.store_id), ids = JSON.parse(sc.product_ids || '[]');
  const ps = ids.map(getP).filter(p => p && p.active && p.store_id === sc.store_id).slice(0, 25);
  const e = new EmbedBuilder().setColor(parseInt(String(sc.color || st?.color || '#D4AF37').replace('#', ''), 16) || 0xD4AF37)
    .setTitle(clip(sc.title || st?.name || 'Loja', 256)).setDescription(clip(sc.description || '\u200b', 4000));
  if (sc.image) e.setImage(absUrl(sc.image)); if (sc.thumb) e.setThumbnail(absUrl(sc.thumb));
  const ft = sc.footer || st?.footer; if (ft) e.setFooter({ text: clip(ft, 2048) });
  const comps = [];
  if (ps.length) comps.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('pick').setPlaceholder('Selecione um produto')
    .addOptions(ps.map(p => { const a = avail(p); return { label: clip(p.name, 100), description: clip(brl(p.price) + ' • ' + (a === 0 ? 'esgotado' : a < 0 ? 'disponível' : a + ' em estoque'), 100), value: String(p.id) }; }))));
  comps.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('cart').setLabel('Carrinho').setEmoji('🧾').setStyle(ButtonStyle.Primary)));
  return { embeds: [e], components: comps };
}
async function privateChannel(st, uid, name) {
  need(st?.guild_id, 'A loja precisa de guild_id para canais privados.');
  const g = await client.guilds.fetch(st.guild_id); name = String(name).toLowerCase().replace(/[^a-z0-9-_]/g, '-').slice(0, 90);
  const old = (await g.channels.fetch()).find(c => c && c.name === name && c.type === ChannelType.GuildText); if (old) return old;
  const P = PermissionFlagsBits;
  return g.channels.create({ name, type: ChannelType.GuildText, permissionOverwrites: [
    { id: g.id, deny: [P.ViewChannel] }, { id: uid, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory] },
    { id: client.user.id, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles] }] });
}
async function sendDM(uid, msg, st, oid) {
  try { await (await client.users.fetch(uid)).send(msg); return 'dm'; }
  catch (e) {
    if (st?.guild_id && snow(uid)) { try { const ch = await privateChannel(st, uid, `pedido-${oid || 'x'}-${String(uid).slice(-4)}`);
      await ch.send({ ...msg, content: `<@${uid}> sua DM está fechada — a mensagem está neste canal privado.\n${msg.content || ''}` }); return 'ticket'; } catch (e2) { console.log('fallback ticket falhou:', e2.message); } }
    return 'falhou';
  }
}
async function notify(o, ev, buyerMsg, staff) {
  const st = getStore(o.store_id), c = dmCfg(st)[ev]; if (!c.on) return null;
  const off = db.prepare('SELECT product_id FROM order_items WHERE order_id=?').all(o.id).some(i => { try { return JSON.parse(getP(i.product_id)?.dm_json || '{}')[ev] === false; } catch { return false; } });
  const out = {}, sm = () => ({ embeds: [new EmbedBuilder().setColor(col(st)).setTitle(staff.title).setDescription(clip(staff.d, 4000))] });
  if (c.buyer && buyerMsg && !off) out.buyer = await sendDM(o.user_id, buyerMsg, st, o.id);
  const ids = new Set(); if (c.owner && E.OWNER_ID) ids.add(E.OWNER_ID); if (c.staff) String(st?.staff_ids || '').split(/[\s,;]+/).filter(snow).forEach(x => ids.add(x));
  for (const id of ids) out[id] = await sendDM(id, sm(), null, o.id);
  if (c.role && snow(c.role) && st?.support_channel) { try { const ch = await client.channels.fetch(st.support_channel); await ch.send({ ...sm(), content: `<@&${c.role}>`, allowedMentions: { roles: [c.role] } }); out.role = 'canal'; } catch { out.role = 'falhou'; } }
  return out;
}
async function publishShowcase(sc, chId) {
  need(snow(chId), 'ID de canal inválido.');
  const ch = await client.channels.fetch(chId), st = getStore(sc.store_id);
  if (st.guild_id && ch.guildId !== st.guild_id) throw new Error('O canal não pertence ao servidor desta loja.');
  const msg = showcaseMsg(sc);
  if (sc.message_id && sc.channel_id === chId) { try { await (await ch.messages.fetch(sc.message_id)).edit(msg); return 'atualizada'; } catch {} }
  const m = await ch.send(msg); db.prepare('UPDATE showcases SET channel_id=?,message_id=? WHERE id=?').run(chId, m.id, sc.id); return 'publicada';
}
async function testFlow(sc, mode, userId) {
  const st = getStore(sc.store_id), rep = [];
  const step = async (n, f) => { try { rep.push({ step: n, ok: true, detail: (await f()) || 'ok' }); } catch (e) { rep.push({ step: n, ok: false, detail: e.message }); } };
  let dest;
  if (mode === 'dm') dest = async m => { await (await client.users.fetch(userId)).send(m); };
  else { let ch; await step('Canal privado', async () => { ch = await privateChannel(st, userId, 'teste-vitrine-' + sc.id); return '#' + ch.name; }); if (!ch) return rep; dest = m => ch.send(m); }
  const p0 = JSON.parse(sc.product_ids || '[]').map(getP).filter(Boolean)[0], price = p0?.price ?? 10;
  await step('Vitrine', async () => { await dest(showcaseMsg(sc)); return 'enviada'; });
  await step('Cupom', async () => { const d = +(price * 0.1).toFixed(2); await dest({ embeds: [new EmbedBuilder().setColor(col(st)).setTitle('🧪 Teste de cupom')
    .setDescription(`Cupom **TESTE10** (-10%) em ${p0?.name || 'produto'}\nSubtotal ${brl(price)} → desconto -${brl(d)} → **${brl(price - d)}**\nRegras: 1 cupom por pedido; uso único por usuário.`)] }); return 'simulado'; });
  await step('Pix (QR + copia e cola)', async () => { const qr = await QRCode.toBuffer(TESTPIX);
    await dest(pixMsg(st, 'TESTE', price, TESTPIX, qr, [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('copyt').setLabel('Copiar Pix').setEmoji('📋').setStyle(ButtonStyle.Primary))], true)); return 'enviado'; });
  const cfg = dmCfg(st);
  for (const ev of ['cart', 'approved', 'delivered']) await step('DM: ' + EVN[ev], async () => {
    const c = cfg[ev]; if (!c.on || !c.buyer) return 'desligada para o comprador';
    const r = await sendDM(userId, { embeds: [new EmbedBuilder().setColor(col(st)).setTitle('🧪 [TESTE] ' + EVN[ev]).setDescription('Mensagem de teste. Nada foi cobrado.')] }, st, 'teste');
    if (r === 'falhou') throw new Error('DM fechada e fallback indisponível (dê "Gerenciar Canais" ao bot)'); return r === 'dm' ? 'DM entregue' : 'DM fechada → enviado em canal privado'; });
  return rep;
}
async function refreshPanels(pid) {
  const p = getP(pid); if (!p) return;
  for (const r of db.prepare('SELECT * FROM panels WHERE product_id=?').all(pid)) {
    try { const ch = await client.channels.fetch(r.channel_id); const m = await ch.messages.fetch(r.message_id); await m.edit(productMsg(p)); }
    catch { db.prepare('DELETE FROM panels WHERE message_id=?').run(r.message_id); }
  }
}
const refreshOrder = id => db.prepare('SELECT DISTINCT product_id FROM order_items WHERE order_id=?').all(id).forEach(r => refreshPanels(r.product_id));

// ---------- carrinho privado (canal por comprador, dentro da categoria da loja) ----------
const cartLock = new Map();
const staffIds = st => [...new Set(String(st?.staff_ids || '').split(/[\s,;]+/).filter(snow))];
function chanCartMsg(cc, content = '') {
  const ou = cc.user_id, c = cartInfo(ou), st = getStore(cc.store_id), selId = c.items.some(i => i.id === cc.sel) ? cc.sel : c.items[0]?.id, off = !c.items.length;
  const e = new EmbedBuilder().setColor(col(st)).setTitle('🛒 Carrinho — ' + clip(st?.name || 'Loja', 200));
  if (off) e.setDescription('Carrinho vazio. Escolha um produto no menu abaixo.');
  else e.setDescription(clip(c.items.map(i => `${i.id === selId ? '▶ ' : '▫️ '}**${i.qty}x** ${i.name} — ${brl(i.price * i.qty)}`).join('\n'), 4000)).addFields(
    { name: 'Subtotal', value: brl(c.subtotal), inline: true },
    { name: 'Cupom', value: c.coupon ? `${c.coupon.code} (-${c.coupon.percent}%${c.coupon.ids.length ? ' nos itens elegíveis' : ''}) = -${brl(c.discount)}` : 'Nenhum', inline: true },
    { name: 'Total', value: '**' + brl(c.total) + '**', inline: true }).setFooter({ text: '▶ = item selecionado (use −1 / +1 / Remover nele). 1 cupom por pedido.' });
  const rows = [], prods = db.prepare('SELECT * FROM products WHERE store_id=? AND active=1 ORDER BY id LIMIT 25').all(cc.store_id);
  if (prods.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('c:add').setPlaceholder('➕ Adicionar outro produto...')
    .addOptions(prods.map(p => ({ label: clip(p.name, 100), description: clip(brl(p.price) + (avail(p) === 0 ? ' • esgotado' : ''), 100), value: String(p.id) })))));
  if (!off) {
    rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('c:sel').setPlaceholder('Selecionar item para ajustar...')
      .addOptions(c.items.slice(0, 25).map(i => ({ label: clip(`${i.qty}x ${i.name}`, 100), value: String(i.id), default: i.id === selId })))));
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('c:-').setLabel('−1').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('c:+').setLabel('+1').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('c:del').setLabel('Remover item').setEmoji('🗑️').setStyle(ButtonStyle.Danger)));
  }
  rows.push(new ActionRowBuilder().addComponents(
    c.coupon ? new ButtonBuilder().setCustomId('c:cupom_rm').setLabel('Remover cupom').setEmoji('❌').setStyle(ButtonStyle.Secondary)
      : new ButtonBuilder().setCustomId('c:cupom').setLabel('Cupom').setEmoji('🎟️').setStyle(ButtonStyle.Secondary).setDisabled(off),
    new ButtonBuilder().setCustomId('c:pay').setLabel('Finalizar Compra (Gerar Pix)').setEmoji('💳').setStyle(ButtonStyle.Success).setDisabled(off),
    new ButtonBuilder().setCustomId('c:cancel').setLabel('Cancelar / Fechar').setStyle(ButtonStyle.Danger)));
  return { content, embeds: [e], components: rows, files: [] };
}
const getCC = (uid, sid) => db.prepare('SELECT * FROM cart_channels WHERE user_id=? AND store_id=?').get(uid, sid);
async function refreshCartMsg(cc, content = '') {
  const ch = await client.channels.fetch(cc.channel_id), m = chanCartMsg(cc, content);
  try { await (await ch.messages.fetch(cc.message_id)).edit(m); } catch { const n = await ch.send(m); db.prepare('UPDATE cart_channels SET message_id=? WHERE channel_id=?').run(n.id, cc.channel_id); }
  return ch;
}
async function createCartChannel(st, uid, uname) {
  need(st.guild_id, 'A loja precisa de guild_id para criar o carrinho.');
  const g = await client.guilds.fetch(st.guild_id), P = PermissionFlagsBits;
  need(await g.members.fetch(uid).catch(() => null), 'Você precisa estar no servidor da loja.');
  const cat = snow(st.category_id) ? await g.channels.fetch(st.category_id).catch(() => null) : null;
  const staff = []; for (const id of staffIds(st)) if (id !== uid && await g.members.fetch(id).catch(() => null)) staff.push(id);
  const name = 'carrinho-' + (String(uname).toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 80) || String(uid).slice(-6));
  const ch = await g.channels.create({ name, type: ChannelType.GuildText, ...(cat && cat.type === ChannelType.GuildCategory ? { parent: cat.id } : {}),
    topic: `Carrinho de ${uname} — ${st.name}`, permissionOverwrites: [
      { id: g.id, type: 0, deny: [P.ViewChannel] },
      { id: uid, type: 1, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory] },
      ...staff.map(id => ({ id, type: 1, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory] })),
      { id: client.user.id, type: 1, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ReadMessageHistory, P.ManageChannels] }] });
  const cc = { user_id: uid, store_id: st.id, channel_id: ch.id, message_id: '', username: uname, sel: null };
  const m = await ch.send({ ...chanCartMsg(cc), content: `<@${uid}>` });
  db.prepare('INSERT OR REPLACE INTO cart_channels(user_id,store_id,channel_id,message_id,username,sel,created_at) VALUES(?,?,?,?,?,?,?)').run(uid, st.id, ch.id, m.id, uname, null, now());
  return ch;
}
// botão "Comprar": adiciona ao carrinho existente da loja ou cria o canal privado
async function openCart(uid, uname, pid) {
  const p = addToCart(uid, pid), st = getStore(p.store_id), key = uid + ':' + st.id;
  while (cartLock.has(key)) await cartLock.get(key).catch(() => {});
  const job = (async () => {
    let cc = getCC(uid, st.id), ch = cc && await client.channels.fetch(cc.channel_id).catch(() => null);
    if (cc && !ch) { db.prepare('DELETE FROM cart_channels WHERE channel_id=?').run(cc.channel_id); cc = null; }
    if (cc) { db.prepare('UPDATE cart_channels SET sel=? WHERE channel_id=?').run(pid, cc.channel_id); await refreshCartMsg({ ...cc, sel: pid }, `✅ **${p.name}** adicionado.`); return { ch, created: false, p }; }
    return { ch: await createCartChannel(st, uid, uname), created: true, p };
  })();
  cartLock.set(key, job); try { return await job; } finally { cartLock.delete(key); }
}
function closeCart(cc, delay = 20000, msg = '') {
  db.prepare('DELETE FROM cart_channels WHERE channel_id=?').run(cc.channel_id);
  setTimeout(async () => { try { const ch = await client.channels.fetch(cc.channel_id); if (msg) await ch.send(msg).catch(() => {}); await ch.delete('Carrinho encerrado'); } catch {} }, delay);
}
const closeCartFor = (uid, sid, delay, msg) => { const cc = getCC(uid, sid); if (cc) { client.channels.fetch(cc.channel_id).then(ch => msg && ch.send(msg)).catch(() => {}); closeCart(cc, delay); } };
const closeIfCart = (chId, delay) => { const cc = db.prepare('SELECT * FROM cart_channels WHERE channel_id=?').get(chId); if (cc) closeCart(cc, delay); };
setInterval(() => { for (const cc of db.prepare('SELECT * FROM cart_channels WHERE created_at<?').all(now() - 6 * 36e5))
  if (!db.prepare("SELECT 1 FROM orders WHERE user_id=? AND store_id=? AND status='pending'").get(cc.user_id, cc.store_id)) closeCart(cc, 100, '⌛ Carrinho encerrado por inatividade.'); }, 10 * 60000);
// interações dos controles do carrinho (customId "c:*")
async function cartAction(i) {
  const cc = db.prepare('SELECT * FROM cart_channels WHERE channel_id=?').get(i.channelId); if (!cc) throw new Error('Este carrinho não está mais ativo.');
  const st = getStore(cc.store_id), ou = cc.user_id, act = i.customId.slice(2);
  if (i.user.id !== ou && !isStaff(st, i.user.id)) throw new Error('Este carrinho não é seu.');
  const ci = () => cartInfo(ou), upd = (txt = '') => { const f = getCC(ou, cc.store_id) || cc; return i.update(chanCartMsg(f, txt)); };
  const setSel = id => { db.prepare('UPDATE cart_channels SET sel=? WHERE channel_id=?').run(id, cc.channel_id); cc.sel = id; };
  const cur = () => { const it = ci().items; return it.find(x => x.id === cc.sel) || it[0]; };
  if (act === 'add') { const pid = +i.values[0], p = getP(pid); need(p && p.store_id === cc.store_id, 'Produto não pertence a esta loja.'); addToCart(ou, pid); setSel(pid); return upd(`✅ **${p.name}** adicionado.`); }
  if (act === 'sel') { setSel(+i.values[0]); return upd(); }
  if (act === '+') { const it = cur(); need(it, 'Carrinho vazio.'); addToCart(ou, it.id); setSel(it.id); return upd(); }
  if (act === '-') { const it = cur(); need(it, 'Carrinho vazio.'); db.prepare('UPDATE cart SET qty=qty-1 WHERE user_id=? AND product_id=?').run(ou, it.id);
    db.prepare('DELETE FROM cart WHERE user_id=? AND product_id=? AND qty<=0').run(ou, it.id); return upd(); }
  if (act === 'del') { const it = cur(); need(it, 'Carrinho vazio.'); db.prepare('DELETE FROM cart WHERE user_id=? AND product_id=?').run(ou, it.id); return upd(`🗑️ **${it.name}** removido.`); }
  if (act === 'cupom') return i.showModal(new ModalBuilder().setCustomId('c:cupom_modal').setTitle('Cupom de desconto').addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('code').setLabel('Código do cupom').setStyle(TextInputStyle.Short).setRequired(true))));
  if (act === 'cupom_modal') { const code = i.fields.getTextInputValue('code').trim().toUpperCase(), c = ci();
    need(c.items.length, 'Seu carrinho está vazio.'); const v = validCoupon(c.sid, code, ou, c.items); need(!v.err, v.err);
    db.prepare('INSERT OR REPLACE INTO cart_coupon VALUES(?,?)').run(ou, v.c.code); return upd(`🎟️ Cupom **${v.c.code}** aplicado!`); }
  if (act === 'cupom_rm') { db.prepare('DELETE FROM cart_coupon WHERE user_id=?').run(ou); return upd('🎟️ Cupom removido.'); }
  if (act === 'cancel') { db.prepare('DELETE FROM cart WHERE user_id=?').run(ou); db.prepare('DELETE FROM cart_coupon WHERE user_id=?').run(ou);
    await i.update({ content: '❌ Carrinho cancelado. Este canal será fechado em 5s.', embeds: [], components: [], files: [] }); return closeCart(cc, 5000); }
  if (act === 'pay') {
    await i.deferUpdate();
    const oid = checkout(ou, cc.username || i.user.username); refreshOrder(oid); const o = getOrder(oid);
    if (o.amount <= 0) { await markPaid(oid); return i.editReply({ content: `✅ Pedido #${oid} aprovado! Entrega enviada (DM ou canal privado).`, embeds: [], components: [], files: [] }); }
    let pix; try { pix = await createPix(o); } catch (e) { await cancelOrder(oid); throw new Error('Não foi possível gerar o PIX: ' + e.message); }
    const td = pix?.point_of_interaction?.transaction_data;
    if (!td?.qr_code || !td?.qr_code_base64) { await cancelOrder(oid); throw new Error('O Mercado Pago não retornou o Pix. Tente novamente.'); }
    db.prepare('UPDATE orders SET mp_id=?,pix_code=? WHERE id=?').run(String(pix.id), td.qr_code, oid);
    const qr = Buffer.from(td.qr_code_base64, 'base64');
    notify(getOrder(oid), 'cart', pixMsg(getStore(o.store_id), oid, o.amount, td.qr_code, qr, pixRows(oid)), { title: '🛒 Pedido aguardando Pix', d: `Pedido #${oid} • ${o.username} • ${brl(o.amount)}` }).catch(e => console.log('notify cart', e.message));
    return i.editReply(pixMsg(getStore(o.store_id), oid, o.amount, td.qr_code, qr, pixRows(oid)));
  }
  throw new Error('Ação desconhecida.');
}

// ---------- entrega ----------
async function deliver(id, auto) {
  const o = getOrder(id); if (!o) return false; let txt = '';
  for (const i of db.prepare('SELECT * FROM order_items WHERE order_id=?').all(id)) {
    const p = getP(i.product_id), ks = db.prepare('SELECT chave FROM product_keys WHERE order_id=? AND product_id=?').all(id, i.product_id).map(k => k.chave);
    txt += `**${i.name}** x${i.qty}\n` + (p?.content ? p.content + '\n' : '') + (ks.length ? ks.map(k => '`' + k + '`').join('\n') + '\n' : '') + '\n';
  }
  const st = getStore(o.store_id);
  const msg = txt.length > 3900 ? { content: `✅ Pedido #${id}`, files: [new AttachmentBuilder(Buffer.from(txt.replace(/[*`]/g, '')), { name: `pedido-${id}.txt` })] }
    : { embeds: [new EmbedBuilder().setColor(col(st)).setTitle(`✅ Pedido #${id} entregue`).setDescription(txt || '—')] };
  let ok;
  if (auto) { const r = await notify(o, 'delivered', msg, { title: '📦 Entrega realizada', d: `Pedido #${id} • ${o.username} • ${brl(o.amount)}` }); ok = !!r?.buyer && r.buyer !== 'falhou'; }
  else ok = (await sendDM(o.user_id, msg, st, id)) !== 'falhou';
  if (ok) db.prepare('UPDATE orders SET delivered=1 WHERE id=?').run(id);
  if (ok && auto) askFeedback(getOrder(id)).catch(() => {});
  else if (auto) notify(o, 'support', null, { title: '⚠️ Entrega pendente', d: `Pedido #${id} (${o.username}) não foi entregue (DM desligada/fechada). Use "Reenviar" no painel ou /entregar.` }).catch(() => {});
  return ok;
}
// ---------- avaliações (feedback) ----------
async function askFeedback(o) {
  const st = getStore(o?.store_id); if (!o || !snow(st?.feedback_channel) || db.prepare('SELECT 1 FROM feedbacks WHERE order_id=?').get(o.id)) return false;
  try {
    await (await client.users.fetch(o.user_id)).send({ embeds: [new EmbedBuilder().setColor(col(st)).setTitle('⭐ Como foi sua compra?').setDescription(`Pedido #${o.id} — ${st.name}\nToque numa nota para avaliar (leva 5 segundos).`)],
      components: [new ActionRowBuilder().addComponents([1, 2, 3, 4, 5].map(n => new ButtonBuilder().setCustomId(`fb:${o.id}:${n}`).setLabel('⭐'.repeat(n)).setStyle(ButtonStyle.Secondary)))] });
    return true;
  } catch { return false; }
}
async function feedbackAction(i) {
  const [k, oid, n] = i.customId.split(':'), o = getOrder(+oid), stars = +n;
  if (!o || o.user_id !== i.user.id || o.status !== 'paid') return i.reply(eph({ content: '❌ Este pedido não é seu.' }));
  if (!(stars >= 1 && stars <= 5)) return i.reply(eph({ content: '❌ Nota inválida.' }));
  if (db.prepare('SELECT 1 FROM feedbacks WHERE order_id=?').get(o.id)) return i.reply(eph({ content: '✅ Você já avaliou este pedido. Obrigado!' }));
  if (k === 'fb') return i.showModal(new ModalBuilder().setCustomId(`fbm:${o.id}:${stars}`).setTitle(`Sua nota: ${'⭐'.repeat(stars)}`)
    .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('c').setLabel('Comentário (opcional)').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(800))));
  const comment = i.fields.getTextInputValue('c').trim(), st = getStore(o.store_id);
  const ins = db.prepare('INSERT OR IGNORE INTO feedbacks(store_id,order_id,user_id,username,stars,comment,created_at) VALUES(?,?,?,?,?,?,?)').run(o.store_id, o.id, o.user_id, o.username, stars, comment, now());
  if (ins.changes && snow(st?.feedback_channel)) {
    try {
      const ch = await client.channels.fetch(st.feedback_channel);
      if (!st.guild_id || ch.guildId === st.guild_id) await ch.send({ embeds: [new EmbedBuilder().setColor(col(st)).setTitle(`${'⭐'.repeat(stars)}${'☆'.repeat(5 - stars)} Nova avaliação`)
        .setDescription(comment ? clip(comment, 1000) : '*Sem comentário*').addFields({ name: 'Cliente', value: clip(o.username || 'Cliente', 100), inline: true },
          { name: 'Produtos', value: clip(db.prepare("SELECT group_concat(qty||'x '||name,', ') FROM order_items WHERE order_id=?").pluck().get(o.id) || '—', 300), inline: true }, { name: 'Pedido', value: '#' + o.id, inline: true })
        .setFooter({ text: st.name }).setTimestamp()] });
    } catch (e) { console.log('feedback canal:', e.message); }
  }
  const done = { embeds: [new EmbedBuilder().setColor(col(st)).setTitle('💛 Obrigado pela avaliação!').setDescription('⭐'.repeat(stars))], components: [] };
  return i.isFromMessage() ? i.update(done) : i.reply(eph(done));
}
async function markPaid(id) {
  const r = db.prepare("UPDATE orders SET status='paid',paid_at=? WHERE id=? AND status='pending'").run(now(), id);
  if (!r.changes) return false;
  const o = getOrder(id), st = getStore(o.store_id);
  closeCartFor(o.user_id, o.store_id, 30000, '✅ Pagamento confirmado! Sua entrega foi enviada. Este canal fecha em 30s.');
  try { await notify(o, 'approved', { embeds: [new EmbedBuilder().setColor(col(st)).setTitle('✅ Pagamento aprovado').setDescription(`Pedido #${id} — ${brl(o.amount)}. Sua entrega está a caminho.`)] }, { title: '💰 Venda aprovada', d: `Pedido #${id} • ${o.username} • ${brl(o.amount)}` }); } catch (e) { console.log('notify approved', e.message); }
  try { await deliver(id, true); } catch (e) { console.log('deliver', e.message); }
  refreshOrder(id); backupDb(); return true;
}

// ---------- Mercado Pago ----------
const mpTok = sid => getStore(sid)?.mp_token || E.MP_ACCESS_TOKEN;
async function mp(path, opt = {}, sid = 1) {
  const tok = mpTok(sid); if (!tok) throw new Error('Token do Mercado Pago não configurado para esta loja.');
  const r = await fetch('https://api.mercadopago.com' + path, { ...opt, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', ...opt.headers } });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.message || 'Erro Mercado Pago (' + r.status + ')'); return j;
}
const createPix = o => mp('/v1/payments', { method: 'POST', headers: { 'X-Idempotency-Key': 'order-' + o.id }, body: JSON.stringify({
  transaction_amount: o.amount, description: 'Pedido #' + o.id, payment_method_id: 'pix', external_reference: String(o.id),
  ...(BASE.startsWith('https') ? { notification_url: BASE + '/webhook/mp/' + o.store_id } : {}),
  date_of_expiration: new Date(now() + 30 * 60000).toISOString().replace('Z', '+00:00'),
  payer: { email: `cliente${o.user_id}@email.com` } }) }, o.store_id);
async function checkPayment(o) {
  const p = await mp('/v1/payments/' + o.mp_id, {}, o.store_id);
  if (p.status === 'approved' && p.transaction_amount >= o.amount) return markPaid(o.id);
  return false;
}
setInterval(async () => {
  for (const o of db.prepare("SELECT * FROM orders WHERE status='pending'").all()) {
    try {
      if (o.mp_id && await checkPayment(o)) continue;
      if (now() - o.created_at > 35 * 60000) { await cancelOrder(o.id); closeCartFor(o.user_id, o.store_id, 10000, '⏰ Pix expirado. Fechando o carrinho.'); }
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

async function regCmds(gid) {
  try { await new REST().setToken(E.DISCORD_TOKEN).put(gid ? Routes.applicationGuildCommands(E.CLIENT_ID, gid) : Routes.applicationCommands(E.CLIENT_ID), { body: commands }); return true; }
  catch (e) { console.log('Registro de comandos falhou', gid || 'global', e.message); return false; }
}
client.once('ready', async () => {
  console.log('Bot online:', client.user.tag);
  const gids = new Set([E.GUILD_ID, ...db.prepare("SELECT guild_id FROM stores WHERE guild_id<>''").pluck().all()].filter(Boolean));
  if (!gids.size) await regCmds(''); for (const g of gids) await regCmds(g);
});

client.on('interactionCreate', async i => {
  try {
    const uid = i.user.id;
    if (i.isAutocomplete()) {
      const f = i.options.getFocused(true), v = String(f.value).toLowerCase();
      const sto = storeOf(i.guildId), rows = sto ? db.prepare(f.name === 'categoria' ? 'SELECT id,name FROM categories WHERE store_id=?' : 'SELECT id,name FROM products WHERE store_id=?').all(sto.id) : [];
      return i.respond(rows.filter(r => r.name.toLowerCase().includes(v)).slice(0, 25).map(r => ({ name: `#${r.id} ${r.name}`.slice(0, 100), value: r.id })));
    }
    if (i.isChatInputCommand()) {
      const st = storeOf(i.guildId); if (!st) return i.reply(eph({ content: 'Este servidor não tem loja cadastrada.' }));
      if (!isStaff(st, uid) && !i.memberPermissions?.has(PermissionFlagsBits.Administrator)) return i.reply(eph({ content: 'Sem permissão.' }));
      const n = i.commandName, ch = i.options.getChannel?.('canal')?.id || i.channelId;
      if (n === 'painel') { const pp = getP(i.options.getInteger('produto')); const ok = pp?.store_id === st.id && await postProduct(ch, pp.id); return i.reply(eph({ content: ok ? '✅ Postado' : '❌ Erro (produto/canal/permissão)' })); }
      if (n === 'painel_categoria') { const cc = db.prepare('SELECT * FROM categories WHERE id=? AND store_id=?').get(i.options.getInteger('categoria'), st.id); const ok = !!cc && await postCategory(ch, cc.id); return i.reply(eph({ content: ok ? '✅ Postado' : '❌ Erro (categoria sem produtos/canal/permissão)' })); }
      if (n === 'chave_add') {
        const pid = i.options.getInteger('produto'); if (getP(pid)?.store_id !== st.id) return i.reply(eph({ content: 'Produto não existe nesta loja.' }));
        const c = addKeys(pid, i.options.getString('chaves')); refreshPanels(pid);
        return i.reply(eph({ content: `✅ ${c} chave(s) adicionada(s). Estoque: ${avail(getP(pid))}` }));
      }
      if (n === 'estoque') { const p = getP(i.options.getInteger('produto')); if (!p || p.store_id !== st.id) return i.reply(eph({ content: 'Produto não existe.' }));
        return i.reply(eph({ content: `**${p.name}**\nEstoque: ${avail(p) < 0 ? 'ilimitado' : avail(p)}\nChaves livres: ${keyFree.get(p.id)} / ${keyTotal.get(p.id)}` })); }
      if (n === 'vendas') { const s = db.prepare("SELECT COALESCE(SUM(amount),0) t,COUNT(*) c FROM orders WHERE status='paid' AND store_id=?").get(st.id);
        return i.reply(eph({ content: `💰 Total: ${brl(s.t)} — ${s.c} venda(s)` })); }
      if (n === 'entregar') { const oo = getOrder(i.options.getInteger('pedido')); const ok = oo?.store_id === st.id && await deliver(oo.id); return i.reply(eph({ content: ok ? '✅ Reenviado' : '❌ DM fechada ou pedido inexistente' })); }
    }
    if (/^fbm?:/.test(String(i.customId || '')) && (i.isButton() || i.isModalSubmit())) return await feedbackAction(i);
    if (String(i.customId || '').startsWith('c:') && (i.isButton() || i.isStringSelectMenu() || i.isModalSubmit())) return await cartAction(i);
    if (i.isButton()) {
      const [k, arg] = i.customId.split(':');
      if (k === 'buy') { await i.deferReply({ flags: 64 });
        try { const r = await openCart(uid, i.user.username, +arg); return i.editReply({ content: r.created ? `🛒 Seu carrinho foi criado: <#${r.ch.id}>` : `✅ **${r.p.name}** adicionado ao seu carrinho: <#${r.ch.id}>` }); }
        catch (e) { console.log('openCart', e.message); return i.editReply(cartMsg(uid, `⚠️ Não consegui abrir o canal de carrinho (${e.message}). Seu carrinho está abaixo.`)); } }
      if (k === 'add') { const p = addToCart(uid, +arg); refreshPanels(p.id); return i.reply(eph(cartMsg(uid, `✅ **${p.name}** adicionado.`))); }
      if (k === 'demo') { const p = getP(+arg); return i.reply(eph({ embeds: [new EmbedBuilder().setColor(0xf1c40f).setTitle('👁️ Demonstração — ' + p.name).setDescription(String(p.demo || '—').slice(0, 4000))] })); }
      if (k === 'desc') { const p = getP(+arg); if (!p) throw new Error('Produto não existe.'); const d = String(p.description), cs = [], c0 = col(getStore(p.store_id));
        for (let o = 0; o < d.length; o += 4000) cs.push(d.slice(o, o + 4000));
        await i.reply(eph({ embeds: [new EmbedBuilder().setColor(c0).setTitle(clip(p.name, 256)).setDescription(cs[0] || '—')] }));
        for (const c of cs.slice(1)) await i.followUp(eph({ embeds: [new EmbedBuilder().setColor(c0).setDescription(c)] })); return; }
      if (k === 'cupom_rm') { db.prepare('DELETE FROM cart_coupon WHERE user_id=?').run(uid); return i.update(cartMsg(uid, '🎟️ Cupom removido.')); }
      if (k === 'copy') { const o = getOrder(+arg); if (!o || o.user_id !== uid || !o.pix_code) return i.reply(eph({ content: 'Pix indisponível.' })); return i.reply(eph({ content: o.pix_code })); }
      if (k === 'copyt') return i.reply(eph({ content: TESTPIX }));
      if (k === 'cart') { const cc = db.prepare('SELECT * FROM cart_channels WHERE user_id=?').get(uid); if (cc && await client.channels.fetch(cc.channel_id).catch(() => null)) return i.reply(eph({ content: `🧾 Seu carrinho: <#${cc.channel_id}>` })); return i.reply(eph(cartMsg(uid))); }
      if (k === 'cupom') return i.showModal(new ModalBuilder().setCustomId('cupom_modal').setTitle('Cupom de desconto').addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('code').setLabel('Código do cupom').setStyle(TextInputStyle.Short).setRequired(true))));
      if (k === 'clear') { db.prepare('DELETE FROM cart WHERE user_id=?').run(uid); db.prepare('DELETE FROM cart_coupon WHERE user_id=?').run(uid); return i.update(cartMsg(uid)); }
      if (k === 'pay') {
        await i.deferUpdate();
        const oid = checkout(uid, i.user.username); refreshOrder(oid); const o = getOrder(oid), st = getStore(o.store_id);
        if (o.amount <= 0) { await markPaid(oid); return i.editReply({ content: `✅ Pedido #${oid} aprovado! Entrega enviada (DM ou canal privado).`, embeds: [], components: [], files: [] }); }
        let pix; try { pix = await createPix(o); } catch (e) { await cancelOrder(oid); throw new Error('Não foi possível gerar o PIX: ' + e.message); }
        const td = pix?.point_of_interaction?.transaction_data;
        if (!td?.qr_code || !td?.qr_code_base64) { await cancelOrder(oid); throw new Error('O Mercado Pago não retornou o Pix. Tente novamente.'); }
        db.prepare('UPDATE orders SET mp_id=?,pix_code=? WHERE id=?').run(String(pix.id), td.qr_code, oid);
        const qr = Buffer.from(td.qr_code_base64, 'base64');
        notify(getOrder(oid), 'cart', pixMsg(st, oid, o.amount, td.qr_code, qr, pixRows(oid)), { title: '🛒 Pedido aguardando Pix', d: `Pedido #${oid} • ${o.username} • ${brl(o.amount)}` }).catch(e => console.log('notify cart', e.message));
        return i.editReply(pixMsg(st, oid, o.amount, td.qr_code, qr, pixRows(oid)));
      }
      if (k === 'chk') { await i.deferReply({ flags: 64 }); const o = getOrder(+arg);
        if (!o || o.user_id !== uid) return i.editReply('Pedido não encontrado.');
        if (o.status === 'paid') { if (!o.delivered) { const ok = await deliver(o.id); return i.editReply(ok ? '✅ Entrega reenviada.' : '⚠️ Não consegui enviar. Abra sua DM ou chame o suporte.'); } return i.editReply('✅ Já pago e entregue.'); }
        if (o.mp_id) await checkPayment(o);
        return i.editReply(getOrder(o.id).status === 'paid' ? '✅ Pagamento confirmado! Veja sua DM.' : '⏳ Ainda não identificamos o pagamento. Aguarde alguns segundos.'); }
      if (k === 'cancel') { const o = getOrder(+arg); if (!o || o.user_id !== uid) return i.reply(eph({ content: 'Pedido não encontrado.' }));
        await cancelOrder(o.id); closeIfCart(i.channelId, 8000); return i.update({ content: '❌ Pedido cancelado.', embeds: [], components: [], files: [] }); }
    }
    if (i.isStringSelectMenu()) {
      if (i.customId === 'pick') { const p = getP(+i.values[0]); if (!p) throw new Error('Produto não existe.'); return i.reply(eph(productMsg(p))); }
      if (i.customId === 'rm') { db.prepare('DELETE FROM cart WHERE user_id=? AND product_id=?').run(uid, +i.values[0]); return i.update(cartMsg(uid)); }
    }
    if (i.isModalSubmit() && i.customId === 'cupom_modal') {
      const code = i.fields.getTextInputValue('code').trim().toUpperCase(), ci = cartInfo(uid);
      if (!ci.items.length) return i.reply(eph({ content: '❌ Seu carrinho está vazio.' }));
      const v = validCoupon(ci.sid, code, uid, ci.items); if (v.err) return i.reply(eph({ content: '❌ ' + v.err }));
      db.prepare('INSERT OR REPLACE INTO cart_coupon VALUES(?,?)').run(uid, v.c.code);
      const m = cartMsg(uid, `🎟️ Cupom **${v.c.code}** aplicado!`);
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
app.post(['/webhook/mp', '/webhook/mp/:sid'], async (req, res) => {
  res.sendStatus(200);
  try {
    const sid = parseInt(req.params.sid) || 1, id = req.body?.data?.id || req.query.id || req.query['data.id']; if (!id) return;
    const p = await mp('/v1/payments/' + id, {}, sid), o = p.external_reference && getOrder(+p.external_reference);
    if (o && o.store_id === sid && p.status === 'approved' && p.transaction_amount >= o.amount) await markPaid(o.id);
  } catch (e) { console.log('webhook', e.message); }
});
const SEC = E.SESSION_SECRET || (E.ADMIN_PASSWORD || E.DISCORD_TOKEN ? crypto.createHash('sha256').update('vs|' + (E.ADMIN_PASSWORD || '') + '|' + (E.DISCORD_TOKEN || '')).digest('hex') : crypto.randomBytes(32).toString('hex')), sign = x => crypto.createHmac('sha256', SEC).update(x).digest('hex');
// token: exp.role.sid.assinatura (formato antigo exp.assinatura continua valendo como superadmin)
const mkToken = (role = 'admin', sid = 0) => { const p = [now() + 6048e5, role, sid].join('.'); return p + '.' + sign(p); };
const okToken = t => { const a = String(t || '').split('.'), s = a.pop(), p = a.join('.'); if (!s || s.length !== 64 || ![1, 3].includes(a.length) || !(+a[0] > now())) return null;
  if (!crypto.timingSafeEqual(Buffer.from(s), Buffer.from(sign(p)))) return null;
  if (a.length === 1) return { role: 'admin', sid: 0 }; return a[1] === 'store' && +a[2] > 0 ? { role: 'store', sid: +a[2] } : a[1] === 'admin' ? { role: 'admin', sid: 0 } : null; };
const safeEq = (x, y) => { const a = crypto.createHash('sha256').update(String(x ?? '')).digest(), b = crypto.createHash('sha256').update(String(y ?? '')).digest(); return crypto.timingSafeEqual(a, b); };
const fails = new Map();
app.post('/api/login', (req, res) => {
  const f = fails.get(req.ip) || { n: 0, t: now() }; if (now() - f.t > 9e5) { f.n = 0; f.t = now(); }
  if (f.n >= 10) return res.status(429).json({ error: 'Muitas tentativas' });
  const b = req.body || {}, ident = String(b.guild_id || b.store_id || '').trim();
  if (!ident) { // superadmin
    if (E.ADMIN_PASSWORD && safeEq(b.password, E.ADMIN_PASSWORD)) { fails.delete(req.ip); return res.json({ token: mkToken('admin'), role: 'admin' }); }
  } else { // dono da loja: guild_id (ou id da loja) + senha da loja
    const s = snow(ident) ? db.prepare('SELECT * FROM stores WHERE guild_id=?').get(ident) : /^\d{1,9}$/.test(ident) ? getStore(+ident) : null;
    if (s && s.panel_password && chkPw(b.password, s.panel_password)) {
      if (!storeOn(s)) return res.status(403).json({ error: 'Licença suspensa ou expirada. Fale com o suporte.' });
      fails.delete(req.ip); return res.json({ token: mkToken('store', s.id), role: 'store', store: { id: s.id, name: s.name, guild_id: s.guild_id } });
    }
    if (!s || !s.panel_password) hashPw('x'); // iguala o tempo de resposta
  }
  f.n++; fails.set(req.ip, f); res.status(401).json({ error: 'Credenciais inválidas' });
});
app.use('/api', (req, res, next) => {
  const a = okToken((req.headers.authorization || '').slice(7)); if (!a) return res.status(401).json({ error: 'auth' });
  if (a.role === 'store') { const s = getStore(a.sid); if (!s || !s.panel_password) return res.status(401).json({ error: 'auth' }); if (!storeOn(s)) return res.status(403).json({ error: 'Licença suspensa ou expirada' }); }
  req.auth = a; next();
});
const r = (m, p, f) => app[m]('/api' + p, async (req, res) => { try { res.json((await f(req, res)) ?? { ok: true }); } catch (e) { res.status(400).json({ error: e.message }); } });
app.use('/api', (req, res, next) => { const isStore = req.auth.role === 'store'; req.sid = isStore ? req.auth.sid : (parseInt(req.headers['x-store']) || 1);
  if (isStore && req.path.startsWith('/stores') && req.method !== 'GET' && !(req.method === 'PUT' && req.path === '/stores/' + req.sid)) return res.status(403).json({ error: 'Apenas o superadmin gerencia lojas.' });
  if (!req.path.startsWith('/stores') && !getStore(req.sid)) return res.status(400).json({ error: 'Loja inexistente' }); next(); });
const own = (t, id, sid) => { const x = db.prepare(`SELECT * FROM ${t} WHERE id=? AND store_id=?`).get(id, sid); need(x, 'Registro não encontrado nesta loja.'); return x; };
const ownO = (id, req) => { const o = getOrder(id); need(o && o.store_id === req.sid, 'Pedido não encontrado nesta loja.'); return o; };
const cleanDm = b => { const o = {}; for (const k in DM0) { const c = (b || {})[k] || {}; o[k] = { on: !!c.on, buyer: !!c.buyer, owner: !!c.owner, staff: !!c.staff, role: snow(c.role) ? String(c.role).trim() : '' }; } return o; };
const pf = (b, sid) => {
  const d = { name: String(b.name || '').trim(), description: norm(b.description), price: +b.price, image: String(b.image || '').trim(), content: norm(b.content), demo: norm(b.demo),
    stock: (b.stock === '' || b.stock == null) ? -1 : parseInt(b.stock), cost: b.cost === '' || b.cost == null ? 0 : +b.cost, category_id: b.category_id ? +b.category_id : null, store_id: sid,
    active: (b.active === false || b.active === 0 || b.active === '0') ? 0 : 1,
    dm_json: JSON.stringify(Object.fromEntries(['cart', 'approved', 'delivered'].filter(k => b.dm && b.dm[k] === false).map(k => [k, false]))) };
  need(d.name, 'Nome obrigatório'); need(d.name.length <= 256, 'Nome até 256 caracteres');
  need(Number.isFinite(d.price) && d.price >= 0, 'Preço inválido'); need(Number.isInteger(d.stock) && d.stock >= -1, 'Estoque inválido (use vazio para ilimitado)');
  need(Number.isFinite(d.cost) && d.cost >= 0, 'Custo inválido'); need(okUrl(d.image), 'Imagem deve ser URL http(s) ou upload');
  if (d.category_id) own('categories', d.category_id, sid); return d;
};
// lojas
const sp = s => { const { mp_token, panel_password, ...x } = s; return { ...x, mp_set: !!mp_token, panel_pw_set: !!panel_password, dm: dmCfg(s) }; };
const setPw = (id, b) => { if (b.panel_clear) db.prepare("UPDATE stores SET panel_password='' WHERE id=?").run(id); const p = String(b.panel_password || ''); if (p) { need(p.length >= 6, 'Senha da loja: mínimo 6 caracteres'); db.prepare('UPDATE stores SET panel_password=? WHERE id=?').run(hashPw(p), id); } };
const setFc = (id, b) => { if (b.feedback_channel === undefined) return; const v = String(b.feedback_channel || '').trim(); need(!v || snow(v), 'Canal de avaliações inválido'); db.prepare('UPDATE stores SET feedback_channel=? WHERE id=?').run(v, id); };
const sf = b => {
  const d = { name: String(b.name || '').trim(), guild_id: String(b.guild_id || '').trim(), color: b.color || '#D4AF37', logo: String(b.logo || ''), footer: String(b.footer || ''), status: b.status === 'suspended' ? 'suspended' : 'active',
    license_until: (b.expires_at || b.license_until) ? +new Date(b.expires_at || b.license_until) : null, fee_percent: b.fee_percent === '' || b.fee_percent == null ? 0.99 : +b.fee_percent,
    staff_ids: String(b.staff_ids || '').trim(), support_channel: String(b.support_channel || '').trim(), category_id: String(b.category_id || '').trim() };
  need(d.name, 'Nome obrigatório'); need(!d.guild_id || snow(d.guild_id), 'guild_id inválido (15-22 dígitos)'); need(hex(d.color), 'Cor inválida (#RRGGBB)');
  need(Number.isFinite(d.fee_percent) && d.fee_percent >= 0 && d.fee_percent < 100, 'Taxa inválida'); need(!d.support_channel || snow(d.support_channel), 'Canal de suporte inválido'); need(!d.category_id || snow(d.category_id), 'Categoria inválida (ID de 15-22 dígitos)');
  need(d.license_until === null || Number.isFinite(d.license_until), 'Data de licença inválida');
  d.staff_ids.split(/[\s,;]+/).filter(Boolean).forEach(x => need(snow(x), 'ID de staff inválido: ' + x));
  if (d.guild_id) need(!db.prepare('SELECT 1 FROM stores WHERE guild_id=? AND id<>?').get(d.guild_id, b.id || 0), 'Este servidor já pertence a outra loja');
  d.expires_at = d.license_until; d.dm_json = b.dm ? JSON.stringify(cleanDm(b.dm)) : null; return d;
};
const chkTok = async t => { const rr = await fetch('https://api.mercadopago.com/users/me', { headers: { Authorization: 'Bearer ' + String(t).trim() } }).catch(() => null); need(rr && rr.ok, 'Token do Mercado Pago inválido.'); };
r('get', '/stores', req => (req.auth.role === 'store' ? [getStore(req.auth.sid)] : db.prepare('SELECT * FROM stores ORDER BY id').all()).map(sp));
r('post', '/stores', async req => { const d = sf(req.body), tok = String(req.body.mp_token || '').trim(); if (tok) await chkTok(tok); d.dm_json ??= JSON.stringify(cleanDm(DM0));
  const id = db.prepare('INSERT INTO stores(name,guild_id,color,logo,footer,mp_token,status,license_until,fee_percent,staff_ids,support_channel,dm_json,created_at,expires_at,category_id) VALUES(@name,@guild_id,@color,@logo,@footer,@mp_token,@status,@license_until,@fee_percent,@staff_ids,@support_channel,@dm_json,@now,@expires_at,@category_id)').run({ ...d, mp_token: tok, now: now() }).lastInsertRowid; setPw(id, req.body); setFc(id, req.body);
  if (d.guild_id) regCmds(d.guild_id); return { id }; });
r('put', '/stores/:id', async req => { const id = +req.params.id, cur = getStore(id); need(cur, 'Loja não encontrada'); let body = req.body || {};
  if (req.auth.role === 'store') { need(id === req.auth.sid, 'Sem permissão para esta loja.'); body = { ...body, name: cur.name, guild_id: cur.guild_id, status: cur.status, license_until: cur.license_until, expires_at: cur.expires_at, panel_password: '', panel_clear: false }; } const d = sf({ ...body, id }), tok = String(body.mp_token || '').trim(); if (tok) await chkTok(tok);
  db.prepare('UPDATE stores SET name=@name,guild_id=@guild_id,color=@color,logo=@logo,footer=@footer,status=@status,license_until=@license_until,fee_percent=@fee_percent,staff_ids=@staff_ids,support_channel=@support_channel,expires_at=@expires_at,category_id=@category_id,dm_json=COALESCE(@dm_json,dm_json) WHERE id=@id').run({ ...d, id }); setPw(id, body); setFc(id, body);
  if (tok) db.prepare('UPDATE stores SET mp_token=? WHERE id=?').run(tok, id); if (body.mp_clear) db.prepare("UPDATE stores SET mp_token='' WHERE id=?").run(id);
  if (d.guild_id) regCmds(d.guild_id); return { id }; });
r('delete', '/stores/:id', req => { const id = +req.params.id; need(id !== 1, 'A loja principal não pode ser removida.');
  need(!db.prepare('SELECT 1 FROM orders WHERE store_id=?').get(id), 'Loja com pedidos: suspenda em vez de remover.'); db.prepare('DELETE FROM stores WHERE id=?').run(id); });
r('get', '/channels', async req => { const s = getStore(req.sid); need(s?.guild_id, 'Configure o guild_id da loja (aba Loja & DMs).');
  const g = await client.guilds.fetch(s.guild_id).catch(() => null); need(g, 'O bot não está neste servidor.');
  return [...(await g.channels.fetch()).values()].filter(c => c && [0, 5].includes(c.type)).map(c => ({ id: c.id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name)); });
// canais e categorias de um servidor (superadmin: qualquer servidor onde o bot está; dono: só o da própria loja)
r('get', '/discord/:guildId/channels', async req => {
  const gid = String(req.params.guildId).trim(); need(snow(gid), 'guildId inválido');
  if (req.auth.role === 'store') need(getStore(req.auth.sid)?.guild_id === gid, 'Sem permissão para este servidor.');
  else need(db.prepare('SELECT 1 FROM stores WHERE guild_id=?').get(gid) || gid === E.GUILD_ID || client.guilds.cache.has(gid), 'Servidor desconhecido.');
  const g = client.guilds.cache.get(gid) || await client.guilds.fetch(gid).catch(() => null); need(g, 'O bot não está neste servidor.');
  const all = [...(await g.channels.fetch()).values()].filter(Boolean), by = (a, b) => a.name.localeCompare(b.name);
  return { channels: all.filter(c => c.type === ChannelType.GuildText).map(c => ({ id: c.id, name: c.name, parentId: c.parentId || null })).sort(by),
    categories: all.filter(c => c.type === ChannelType.GuildCategory).map(c => ({ id: c.id, name: c.name })).sort(by) };
});
// financeiro
r('get', '/finance', req => {
  const q = req.query, off = 3 * 36e5, dd = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') ? s : null;
  const from = dd(q.from) ? Date.parse(q.from + 'T00:00:00Z') + off : 0, to = dd(q.to) ? Date.parse(q.to + 'T23:59:59Z') + off : now() + 864e5, sid = q.all === '1' && req.auth.role === 'admin' ? 0 : req.sid;
  const rows = db.prepare(`SELECT o.id,o.store_id,s.name store,o.username,o.amount,o.status,o.paid_at,o.created_at,o.coupon,
    (SELECT COALESCE(SUM(qty*cost),0) FROM order_items WHERE order_id=o.id) cost, s.fee_percent fee
    FROM orders o JOIN stores s ON s.id=o.store_id WHERE (?=0 OR o.store_id=?) AND o.created_at BETWEEN ? AND ? ORDER BY o.id DESC LIMIT 2000`).all(sid, sid, from, to)
    .map(o => ({ ...o, taxa: +(o.amount * o.fee / 100).toFixed(2), liquido: +(o.amount - o.amount * o.fee / 100 - o.cost).toFixed(2) }));
  const paid = rows.filter(o => o.status === 'paid'), sum = (a, k) => +a.reduce((s, o) => s + o[k], 0).toFixed(2), bruto = sum(paid, 'amount'), by = {};
  for (const o of paid) { const d = new Date(o.paid_at - off).toISOString().slice(0, 10); (by[d] ||= { d, vendas: 0, bruto: 0, liquido: 0 }); by[d].vendas++; by[d].bruto += o.amount; by[d].liquido += o.liquido; }
  return { bruto, taxas: sum(paid, 'taxa'), custos: sum(paid, 'cost'), liquido: sum(paid, 'liquido'), vendas: paid.length, ticket: paid.length ? +(bruto / paid.length).toFixed(2) : 0, pendentes: rows.filter(o => o.status === 'pending').length,
    series: Object.values(by).sort((a, b) => a.d.localeCompare(b.d)), history: rows.filter(o => !q.status || o.status === q.status).slice(0, 300) };
});
r('post', '/upload', req => {
  const m = /^data:image\/(png|jpe?g|webp|gif);base64,(.+)$/.exec(req.body.data || ''); need(m, 'Imagem inválida');
  const name = crypto.randomBytes(8).toString('hex') + '.' + m[1].replace('jpeg', 'jpg'); fs.writeFileSync(DIR + '/uploads/' + name, Buffer.from(m[2], 'base64'));
  return { url: '/uploads/' + name };
});
// categorias
r('get', '/categories', req => db.prepare('SELECT c.*,(SELECT COUNT(*) FROM products WHERE category_id=c.id) n FROM categories c WHERE store_id=? ORDER BY id').all(req.sid));
r('post', '/categories', req => { need(String(req.body.name || '').trim(), 'Nome obrigatório'); return { id: db.prepare('INSERT INTO categories(name,emoji,store_id) VALUES(?,?,?)').run(String(req.body.name).trim(), req.body.emoji || '📦', req.sid).lastInsertRowid }; });
r('put', '/categories/:id', req => { own('categories', +req.params.id, req.sid); need(String(req.body.name || '').trim(), 'Nome obrigatório'); db.prepare('UPDATE categories SET name=?,emoji=? WHERE id=?').run(req.body.name, req.body.emoji || '📦', +req.params.id); });
r('delete', '/categories/:id', req => { own('categories', +req.params.id, req.sid); db.prepare('UPDATE products SET category_id=NULL WHERE category_id=?').run(+req.params.id); db.prepare('DELETE FROM categories WHERE id=?').run(+req.params.id); });
// produtos
r('get', '/products', req => db.prepare('SELECT p.*,c.name cat FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.store_id=? ORDER BY p.id DESC').all(req.sid)
  .map(p => ({ ...p, avail: avail(p), keys: keyTotal.get(p.id), keys_free: keyFree.get(p.id) })));
const PINS = 'name,description,price,image,content,demo,stock,cost,category_id,store_id,active,dm_json';
r('post', '/products', req => ({ id: db.prepare(`INSERT INTO products(${PINS}) VALUES(@name,@description,@price,@image,@content,@demo,@stock,@cost,@category_id,@store_id,@active,@dm_json)`).run(pf(req.body, req.sid)).lastInsertRowid }));
r('put', '/products/:id', req => { const id = +req.params.id; own('products', id, req.sid); const d = pf(req.body, req.sid);
  db.prepare('UPDATE products SET name=@name,description=@description,price=@price,image=@image,content=@content,demo=@demo,stock=@stock,cost=@cost,category_id=@category_id,active=@active,dm_json=@dm_json WHERE id=@id AND store_id=@store_id').run({ ...d, id });
  refreshPanels(id); return { id }; });
r('delete', '/products/:id', req => { const id = +req.params.id; own('products', id, req.sid); db.prepare('DELETE FROM products WHERE id=?').run(id); db.prepare('DELETE FROM product_keys WHERE product_id=? AND order_id IS NULL').run(id); db.prepare('DELETE FROM cart WHERE product_id=?').run(id); db.prepare('DELETE FROM coupon_products WHERE product_id=?').run(id); });
// chaves
r('get', '/products/:id/keys', req => { own('products', +req.params.id, req.sid); return db.prepare('SELECT id,chave,order_id FROM product_keys WHERE product_id=? ORDER BY id DESC LIMIT 500').all(+req.params.id); });
r('post', '/products/:id/keys', req => { own('products', +req.params.id, req.sid); const n = addKeys(+req.params.id, req.body.keys || ''); need(n > 0, 'Nenhuma chave informada'); refreshPanels(+req.params.id); return { added: n }; });
r('delete', '/keys/:id', req => { const k = db.prepare('SELECT k.product_id FROM product_keys k JOIN products p ON p.id=k.product_id WHERE k.id=? AND k.order_id IS NULL AND p.store_id=?').get(+req.params.id, req.sid);
  need(k, 'Chave não encontrada (ou já vendida).'); db.prepare('DELETE FROM product_keys WHERE id=?').run(+req.params.id); refreshPanels(k.product_id); });
// cupons
r('get', '/coupons', req => db.prepare('SELECT * FROM cupons WHERE store_id=? ORDER BY id DESC').all(req.sid).map(c => ({ ...c, product_ids: db.prepare('SELECT product_id FROM coupon_products WHERE coupon_id=?').pluck().all(c.id) })));
r('post', '/coupons', req => {
  const b = req.body, code = String(b.code || '').trim().toUpperCase(), pc = +b.percent, uses = b.uses === '' || b.uses == null ? -1 : parseInt(b.uses), ids = [...new Set((b.product_ids || []).map(Number))];
  need(/^[A-Z0-9_-]{2,32}$/.test(code), 'Código: 2-32 caracteres (letras, números, _ ou -)'); need(pc > 0 && pc <= 100, 'Desconto deve ser 1-100%'); need(Number.isInteger(uses) && (uses === -1 || uses >= 1), 'Usos: vazio (∞) ou número ≥ 1');
  ids.forEach(p => own('products', p, req.sid)); need(!db.prepare('SELECT 1 FROM cupons WHERE store_id=? AND code=?').get(req.sid, code), 'Já existe um cupom com este código.');
  db.transaction(() => { const id = db.prepare('INSERT INTO cupons(store_id,code,percent,uses_left,once_per_user) VALUES(?,?,?,?,?)').run(req.sid, code, pc, uses, b.once_per_user === false ? 0 : 1).lastInsertRowid; ids.forEach(p => db.prepare('INSERT INTO coupon_products VALUES(?,?)').run(id, p)); })();
});
r('delete', '/coupons/:id', req => { own('cupons', +req.params.id, req.sid); db.prepare('DELETE FROM cupons WHERE id=?').run(+req.params.id); db.prepare('DELETE FROM coupon_products WHERE coupon_id=?').run(+req.params.id); });
// pedidos / clientes / DM manual
r('get', '/orders', req => db.prepare("SELECT o.*,(SELECT group_concat(qty||'x '||name,', ') FROM order_items WHERE order_id=o.id) items FROM orders o WHERE o.store_id=? ORDER BY id DESC LIMIT 300").all(req.sid));
r('post', '/orders/:id/approve', async req => { ownO(+req.params.id, req); await markPaid(+req.params.id); });
r('post', '/orders/:id/cancel', async req => { ownO(+req.params.id, req); return { ok: await cancelOrder(+req.params.id) }; });
r('post', '/orders/:id/feedback', async req => { const o = ownO(+req.params.id, req); need(o.status === 'paid', 'Só pedidos pagos.'); need(snow(getStore(req.sid).feedback_channel), 'Escolha o canal de avaliações em Configurações da Loja.');
  need(!db.prepare('SELECT 1 FROM feedbacks WHERE order_id=?').get(o.id), 'Este pedido já foi avaliado.'); need(await askFeedback(o), 'Não consegui enviar (DM do comprador fechada).'); });
r('post', '/orders/:id/resend', async req => { ownO(+req.params.id, req); return { ok: await deliver(+req.params.id) }; });
r('get', '/customers', req => db.prepare("SELECT user_id,MAX(username) username,COUNT(*) compras,SUM(amount) total,MAX(paid_at) ultima FROM orders WHERE status='paid' AND store_id=? GROUP BY user_id ORDER BY total DESC").all(req.sid));
r('post', '/dm/send', async req => {
  const s = getStore(req.sid), cfg = dmCfg(s).support, b = req.body, t = String(b.text || '').trim(); need(cfg.on, 'DMs de suporte estão desligadas nesta loja.'); need(t && t.length <= 4000, 'Texto obrigatório (até 4000 caracteres).');
  const ids = []; if (b.target === 'buyer') ids.push(ownO(+b.orderId, req).user_id);
  else if (b.target === 'owner') { need(E.OWNER_ID, 'OWNER_ID não configurado.'); ids.push(E.OWNER_ID); }
  else if (b.target === 'staff') { String(s.staff_ids).split(/[\s,;]+/).filter(snow).forEach(x => ids.push(x)); need(ids.length, 'Nenhum staff cadastrado.'); }
  else if (b.target === 'role') { need(snow(cfg.role) && snow(s.support_channel), 'Defina cargo e canal de suporte na aba Loja & DMs.'); const ch = await client.channels.fetch(s.support_channel);
    await ch.send({ content: `<@&${cfg.role}> ${clip(t, 1800)}`, allowedMentions: { roles: [cfg.role] } }); return { result: { role: 'canal' } }; }
  else { need(snow(b.userId), 'ID de usuário inválido.'); ids.push(String(b.userId).trim()); }
  const out = {}; for (const id of ids) out[id] = await sendDM(id, { embeds: [new EmbedBuilder().setColor(col(s)).setTitle('📣 Aviso — ' + s.name).setDescription(t)] }, s, 'aviso'); return { result: out };
});
// vitrines
const scf = (b, sid) => {
  const d = { title: String(b.title || '').trim(), description: norm(b.description), color: b.color || '', image: String(b.image || '').trim(), thumb: String(b.thumb || '').trim(), footer: String(b.footer || ''),
    product_ids: JSON.stringify([...new Set((b.product_ids || []).map(Number).filter(Boolean))].slice(0, 25)) };
  need(d.title.length <= 256, 'Título até 256 caracteres'); need(d.description.length <= 4000, 'Descrição da vitrine: o Discord limita embeds a 4000 caracteres (produtos têm botão "Ler descrição completa" para textos longos).');
  need(hex(d.color), 'Cor inválida'); need(okUrl(d.image) && okUrl(d.thumb), 'URL de imagem inválida'); need(d.footer.length <= 2048, 'Rodapé até 2048 caracteres');
  JSON.parse(d.product_ids).forEach(p => own('products', p, sid)); return d;
};
r('get', '/showcases', req => db.prepare('SELECT * FROM showcases WHERE store_id=? ORDER BY id DESC').all(req.sid).map(x => ({ ...x, product_ids: JSON.parse(x.product_ids || '[]') })));
r('post', '/showcases', req => ({ id: db.prepare('INSERT INTO showcases(store_id,title,description,color,image,thumb,footer,product_ids) VALUES(@store_id,@title,@description,@color,@image,@thumb,@footer,@product_ids)').run({ ...scf(req.body, req.sid), store_id: req.sid }).lastInsertRowid }));
r('put', '/showcases/:id', req => { const id = +req.params.id; own('showcases', id, req.sid); db.prepare('UPDATE showcases SET title=@title,description=@description,color=@color,image=@image,thumb=@thumb,footer=@footer,product_ids=@product_ids WHERE id=@id').run({ ...scf(req.body, req.sid), id }); return { id }; });
r('delete', '/showcases/:id', req => { own('showcases', +req.params.id, req.sid); db.prepare('DELETE FROM showcases WHERE id=?').run(+req.params.id); });
r('post', '/showcases/:id/publish', async req => { const sc = own('showcases', +req.params.id, req.sid); need(storeOn(getStore(req.sid)), 'Loja suspensa ou com licença vencida.'); return { result: await publishShowcase(sc, String(req.body.channelId || '').trim()) }; });
r('post', '/showcases/:id/test', async req => { const sc = own('showcases', +req.params.id, req.sid), uid = String(req.body.userId || E.OWNER_ID || '').trim(); need(snow(uid), 'Informe o seu ID de usuário do Discord.');
  need(['dm', 'channel'].includes(req.body.mode), 'Modo inválido'); return { steps: await testFlow(sc, req.body.mode, uid) }; });
// posta o embed exclusivo de UM produto (botão "Comprar") no canal escolhido
r('post', '/products/:id/post', async req => {
  const id = +req.params.id, p = own('products', id, req.sid), channelId = String(req.body.channelId || '').trim(); need(snow(channelId), 'ID do canal inválido');
  const st = getStore(req.sid); need(storeOn(st), 'Loja suspensa ou com licença vencida.'); need(p.active, 'Produto inativo.');
  const ch = await client.channels.fetch(channelId).catch(() => null); need(ch, 'Canal não encontrado (o bot enxerga esse canal?).');
  need(!st.guild_id || ch.guildId === st.guild_id, 'O canal não pertence ao servidor desta loja.');
  need(await postProduct(channelId, id), 'Falha ao postar (confira as permissões do bot no canal).');
});
r('post', '/panel/post', async req => {
  const { channelId, productId, categoryId } = req.body; need(snow(channelId), 'ID do canal inválido');
  if (productId) own('products', +productId, req.sid); else own('categories', +categoryId, req.sid);
  if (req.auth.role === 'store') { const gs = getStore(req.sid).guild_id, ch = await client.channels.fetch(String(channelId).trim()).catch(() => null); need(gs && ch && ch.guildId === gs, 'O canal não pertence ao servidor desta loja.'); }
  const ok = productId ? await postProduct(String(channelId).trim(), +productId) : await postCategory(String(channelId).trim(), +categoryId);
  need(ok, 'Falha ao postar (confira o canal, as permissões do bot e se a categoria tem produtos)');
});
r('post', '/demo-seed', req => {
  let c = db.prepare("SELECT id FROM categories WHERE name='Demonstração' AND store_id=?").pluck().get(req.sid);
  if (!c) c = db.prepare("INSERT INTO categories(name,emoji,store_id) VALUES('Demonstração','🧪',?)").run(req.sid).lastInsertRowid;
  const id = db.prepare(`INSERT INTO products(${PINS}) VALUES(?,?,?,?,?,?,?,?,?,?,1,'{}')`).run('Produto Demonstração', 'Exemplo de como seu produto aparece no painel.\n\n• Imagem\n• Descrição com quebras de linha\n• Preço e estoque', 9.9,
    'https://placehold.co/600x300/0B0B0F/D4AF37.png?text=Produto+Demo', 'Obrigado pela compra! Sua chave está abaixo.', 'Aqui vai o preview/demonstração do produto (texto, link de vídeo, print...).', -1, 0, c, req.sid).lastInsertRowid;
  addKeys(id, 'DEMO-AAAA-1111,DEMO-BBBB-2222,DEMO-CCCC-3333'); return { id };
});
app.use(express.static(__dirname + '/public'));
app.use((err, req, res, next) => res.status(err.status || 400).json({ error: err.type === 'entity.parse.failed' ? 'JSON inválido' : err.message || 'Erro' }));
process.on('unhandledRejection', e => console.error('unhandled', e));
app.listen(E.PORT || 3000, () => console.log('Site na porta', E.PORT || 3000));
if (E.DISCORD_TOKEN) client.login(E.DISCORD_TOKEN); else console.log('⚠️ DISCORD_TOKEN ausente: só o site está rodando.');

// ---------- backup do banco no Discord (substitui Disk pago) ----------
let busy = false, lastMt = 0;
const mt = () => { let m = 0; for (const f of ['', '-wal']) { try { m = Math.max(m, fs.statSync(DIR + '/loja2.db' + f).mtimeMs); } catch {} } return m; };
async function backupDb() {
  const ch = E.BACKUP_CHANNEL_ID; if (!ch || !client.isReady() || busy || mt() === lastMt || fs.existsSync(DIR + '/.restore-failed')) return; busy = true;
  const tmp = DIR + '/backup-tmp.db', cur = mt();
  try {
    await db.backup(tmp);
    const c = await client.channels.fetch(ch);
    const old = (await c.messages.fetch({ limit: 20 })).filter(m => m.author.id === client.user.id && m.attachments.some(a => a.name === 'loja2.db'));
    await c.send({ content: '💾 Backup ' + new Date().toISOString(), files: [new AttachmentBuilder(tmp, { name: 'loja2.db' })] });
    for (const m of old.values()) await m.delete().catch(() => {});
    lastMt = cur;
  } catch (e) { console.log('Backup falhou:', e.message); } finally { busy = false; fs.rm(tmp, { force: true }, () => {}); }
}
setInterval(backupDb, 10 * 60000);
client.once('ready', () => setTimeout(backupDb, 15000));
process.on('SIGTERM', async () => { await backupDb(); process.exit(0); });