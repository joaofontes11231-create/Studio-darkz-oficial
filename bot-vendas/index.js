const crypto = require('crypto');
const fs = require('fs');
const express = require('express');
const {
  Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder,
  ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, AttachmentBuilder, MessageFlags, PermissionFlagsBits,
} = require('discord.js');
const db = require('./db');

const E = process.env, EPH = MessageFlags.Ephemeral;
const testStore = new Map(); // userId -> storeId (testes via DM)
const brl = (n) => 'R$ ' + Number(n || 0).toFixed(2).replace('.', ',');
const now = () => Date.now();
const one = (s, ...p) => db.prepare(s).get(...p);
const all = (s, ...p) => db.prepare(s).all(...p);
const run = (s, ...p) => db.prepare(s).run(...p);
const BASE = () => (E.BASE_URL || '').replace(/\/$/, '');
const jp = (s) => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
const csv = (s) => String(s || '').split(',').map(x => x.trim()).filter(Boolean);

/* ---------- Multi-loja ---------- */
const storeBy = (gid) => one('SELECT * FROM stores WHERE guild_id=?', String(gid));
const storeId = (id) => one('SELECT * FROM stores WHERE id=?', id);
const ownerOf = (st) => st.owner_id || E.OWNER_ID;
const isOwner = (st, u) => u === E.OWNER_ID || (st.owner_id && u === st.owner_id);
const live = (st) => st.license_status === 'active' && (!st.license_until || st.license_until > now());
const LOCK = '🔒 Loja indisponível no momento (licença inativa).';

/* ---------- Mercado Pago (token por loja) ---------- */
async function mp(path, token, opts = {}) {
  const r = await fetch('https://api.mercadopago.com' + path, {
    ...opts, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  return r.json();
}
const createPix = (st, o, desc) => mp('/v1/payments', st.mp_token, {
  method: 'POST', headers: { 'X-Idempotency-Key': crypto.randomUUID() },
  body: JSON.stringify({
    transaction_amount: o.amount, description: desc.slice(0, 200), payment_method_id: 'pix',
    payer: { email: `cliente${o.user_id}@loja.com` }, external_reference: String(o.id),
    notification_url: `${BASE()}/webhook/mp?s=${st.id}`,
    date_of_expiration: new Date(Date.now() + 30 * 60 * 1000).toISOString().replace('Z', '-00:00'),
  }),
});

/* ---------- Produto / estoque ---------- */
const stockOf = (p) => p.mode === 'keys' ? one('SELECT COUNT(*) n FROM stock_keys WHERE product_id=? AND sold_order IS NULL', p.id).n : p.stock;
const avail = (p) => { const s = stockOf(p); return s < 0 ? Infinity : s; };
function productEmbed(p) {
  const s = stockOf(p), cat = p.category_id ? one('SELECT * FROM categories WHERE id=?', p.category_id) : null;
  const e = new EmbedBuilder().setColor(s === 0 ? 0xe74c3c : 0x5865f2).setTitle(p.name).setDescription(p.description || '—')
    .addFields({ name: '💰 Preço', value: brl(p.price), inline: true }, { name: '📦 Estoque', value: s < 0 ? '∞' : s === 0 ? 'ESGOTADO' : String(s), inline: true });
  if (cat) e.addFields({ name: '📂 Categoria', value: cat.name, inline: true });
  if (p.image) e.setImage(p.image);
  return e;
}
function productRow(p) {
  const r = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('add:' + p.id).setLabel('Adicionar ao carrinho').setEmoji('🛒').setStyle(ButtonStyle.Success).setDisabled(stockOf(p) === 0));
  if (p.demo_text || p.demo_image) r.addComponents(new ButtonBuilder().setCustomId('demo:' + p.id).setLabel('Ver demonstração').setEmoji('👁️').setStyle(ButtonStyle.Secondary));
  r.addComponents(new ButtonBuilder().setCustomId('cart').setLabel('Carrinho').setEmoji('🧺').setStyle(ButtonStyle.Primary));
  return r;
}
async function updatePanels(pid) {
  const p = one('SELECT * FROM products WHERE id=?', pid); if (!p) return;
  for (const r of all('SELECT * FROM panels WHERE product_id=?', pid)) {
    try { const m = await (await client.channels.fetch(r.channel_id)).messages.fetch(r.message_id); await m.edit({ embeds: [productEmbed(p)], components: [productRow(p)] }); } catch {}
  }
}
async function postProduct(ch, pid, sid) {
  const p = one('SELECT * FROM products WHERE id=? AND store_id=?', pid, sid); if (!p) return false;
  const m = await ch.send({ embeds: [productEmbed(p)], components: [productRow(p)] });
  run('INSERT INTO panels VALUES(?,?,?)', m.id, ch.id, p.id); return true;
}
async function postCategory(ch, cid, sid) {
  const c = one('SELECT * FROM categories WHERE id=? AND store_id=?', cid, sid);
  const ps = all('SELECT * FROM products WHERE category_id=? AND store_id=? AND active=1 LIMIT 25', cid, sid);
  if (!c || !ps.length) return false;
  const e = new EmbedBuilder().setColor(0x5865f2).setTitle(`${c.emoji || '📂'} ${c.name}`).setDescription('Escolha um produto no menu para ver detalhes, demonstração e adicionar ao carrinho.');
  if (c.image) e.setImage(c.image);
  await ch.send({ embeds: [e], components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('cat').setPlaceholder('Selecione um produto')
    .addOptions(ps.map(p => ({ label: p.name.slice(0, 100), description: brl(p.price), value: String(p.id) })))),
    new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('cart').setLabel('Carrinho').setEmoji('🧺').setStyle(ButtonStyle.Primary))] });
  return true;
}

/* ---------- Carrinho ---------- */
function calcCart(uid, sid) {
  const items = all('SELECT c.qty, p.* FROM cart c JOIN products p ON p.id=c.product_id WHERE c.user_id=? AND p.store_id=?', uid, sid);
  const sub = items.reduce((a, x) => a + x.price * x.qty, 0);
  let coupon = null; const cc = one('SELECT code FROM cart_cpn WHERE user_id=? AND store_id=?', uid, sid);
  if (cc) { coupon = one('SELECT * FROM store_coupons WHERE store_id=? AND code=? AND active=1', sid, cc.code);
    if (!coupon || coupon.uses_left === 0) { coupon = null; run('DELETE FROM cart_cpn WHERE user_id=? AND store_id=?', uid, sid); } }
  const disc = coupon ? Math.round(sub * coupon.percent) / 100 : 0;
  return { items, sub, coupon, disc, total: Math.max(0.01, Math.round((sub - disc) * 100) / 100) };
}
function cartView(uid, sid) {
  const c = calcCart(uid, sid);
  if (!c.items.length) return { embeds: [new EmbedBuilder().setColor(0x95a5a6).setTitle('🧺 Carrinho vazio').setDescription('Adicione produtos pelos painéis da loja.')], components: [] };
  const e = new EmbedBuilder().setColor(0x5865f2).setTitle('🧺 Seu carrinho').setDescription(c.items.map(x => `**${x.qty}x** ${x.name} — ${brl(x.price * x.qty)}`).join('\n'))
    .addFields({ name: 'Subtotal', value: brl(c.sub), inline: true });
  if (c.coupon) e.addFields({ name: `Cupom ${c.coupon.code} (-${c.coupon.percent}%)`, value: '-' + brl(c.disc), inline: true });
  e.addFields({ name: 'Total', value: `**${brl(c.total)}**`, inline: true });
  return { embeds: [e], components: [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('pay').setLabel('Pagar com PIX').setEmoji('💳').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('cpn').setLabel('Cupom').setEmoji('🎟️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('clr').setLabel('Esvaziar').setStyle(ButtonStyle.Danger))] };
}

/* ---------- Seletor de DM (por loja / produto) ---------- */
const DM_DEF = { payment_created: { on: false, targets: ['owner'] }, approved: { on: true, targets: ['owner'] }, delivered: { on: true, targets: ['buyer'] }, support: { on: true, targets: ['owner'] } };
function dmCfg(st, ev, items) {
  let c = { ...DM_DEF[ev], ...(jp(st.dm_json)[ev] || {}) };
  for (const it of items || []) { const o = jp(one('SELECT dm_json FROM products WHERE id=?', it.id)?.dm_json)[ev]; if (o) { c = { ...c, ...o }; break; } }
  return c;
}
function targetIds(st, c, order) {
  const out = new Set();
  for (const t of c.targets || []) {
    if (t === 'buyer' && order) out.add(order.user_id);
    if (t === 'owner' && ownerOf(st)) out.add(ownerOf(st));
    if (t === 'staff') csv(st.staff_ids).forEach(x => out.add(x));
    if (t === 'custom') csv(c.custom).forEach(x => out.add(x));
  }
  return [...out];
}
async function sendDM(uid, msgs) {
  try { const u = await client.users.fetch(uid); for (const m of msgs) await u.send(m); return true; } catch { return false; }
}
async function logChannel(st, t) { if (!st.log_channel) return; try { await (await client.channels.fetch(st.log_channel)).send(t); } catch {} }
const VIEW = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory];
// DM fechada: ticket privado ou botão "Receber aqui" no canal — nunca lança erro, nunca trava o fluxo
async function fallback(st, order, msgs, secret) {
  if (st.fallback === 'none') return false;
  if (st.fallback === 'ticket') {
    try {
      const g = await client.guilds.fetch(st.guild_id);
      const ow = [{ id: g.id, deny: [PermissionFlagsBits.ViewChannel] }, { id: order.user_id, allow: VIEW }, ...csv(st.staff_ids).map(id => ({ id, allow: VIEW }))];
      const ch = await g.channels.create({ name: `pedido-${order.id}`, parent: st.ticket_category || undefined, permissionOverwrites: ow });
      await ch.send(`<@${order.user_id}> sua DM está fechada. Pedido #${order.id}:`);
      for (const m of msgs) await ch.send(m);
      return true;
    } catch (e) { console.error('ticket', e.message); }
  }
  try {
    if (!st.fallback_channel) return false;
    const ch = await client.channels.fetch(st.fallback_channel);
    if (secret) await ch.send({ content: `<@${order.user_id}> não consegui te enviar DM (pedido #${order.id}). Clique para receber aqui (só você vê):`,
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('claim:' + order.id).setLabel('Receber entrega').setEmoji('📥').setStyle(ButtonStyle.Success))] });
    else await ch.send({ content: `<@${order.user_id}>`, ...msgs[0] });
    return true;
  } catch { return false; }
}
// dispara um evento conforme a configuração; retorna true se o comprador foi alcançado
async function notify(st, ev, order, msgs, { items, secret } = {}) {
  let buyerOk = false;
  try {
    const c = dmCfg(st, ev, items);
    if (!c.on) { if (ev === 'delivered' && order) buyerOk = await fallback(st, order, msgs, true); return buyerOk; }
    for (const uid of targetIds(st, c, order)) {
      let ok = await sendDM(uid, msgs);
      const isBuyer = order && uid === order.user_id;
      if (!ok && isBuyer && (ev === 'approved' || ev === 'delivered')) ok = await fallback(st, order, msgs, !!secret);
      if (!ok) await logChannel(st, `⚠️ Não consegui enviar ${ev} para <@${uid}> (DM fechada).`);
      if (isBuyer) buyerOk = ok;
    }
  } catch (e) { console.error('notify', e); }
  return buyerOk;
}
async function manualDM(st, { targets, order, custom, text }) {
  const ids = targetIds(st, { targets, custom }, order); let n = 0;
  for (const id of ids) {
    let ok = await sendDM(id, [{ content: text }]);
    if (!ok && order && id === order.user_id) ok = await fallback(st, order, [{ content: text }], false);
    if (ok) n++;
  }
  return { sent: n, total: ids.length };
}

/* ---------- Checkout / entrega ---------- */
const client = new Client({ intents: [GatewayIntentBits.Guilds] });
function chunks(t, n = 1900) {
  const out = []; let cur = '';
  for (const l of t.split('\n')) { if ((cur + l).length > n) { out.push(cur); cur = ''; } cur += l + '\n'; }
  if (cur.trim()) out.push(cur); return out;
}
async function checkout(i, st) {
  const uid = i.user.id, c = calcCart(uid, st.id);
  if (!c.items.length) return i.editReply({ content: '🧺 Carrinho vazio.' });
  if (!st.mp_token) return i.editReply({ content: '❌ Loja sem credencial de pagamento. Avise o vendedor.' });
  for (const it of c.items) if (avail(it) < it.qty) return i.editReply({ content: `❌ Estoque insuficiente de **${it.name}**.` });
  const items = c.items.map(({ id, name, price, qty }) => ({ id, name, price, qty }));
  const info = run('INSERT INTO orders(store_id,user_id,username,product_id,product_name,coupon,amount,items,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
    st.id, uid, i.user.username, items[0].id, items.map(x => `${x.qty}x ${x.name}`).join(', ').slice(0, 200), c.coupon?.code || null, c.total, JSON.stringify(items), now());
  const order = one('SELECT * FROM orders WHERE id=?', info.lastInsertRowid);
  const pay = await createPix(st, order, `Pedido ${order.id}`);
  const td = pay?.point_of_interaction?.transaction_data;
  if (!td) { run("UPDATE orders SET status='failed' WHERE id=?", order.id); console.error('MP erro:', JSON.stringify(pay)); return i.editReply({ content: '❌ Erro ao gerar PIX. Avise o vendedor.' }); }
  run('UPDATE orders SET mp_id=? WHERE id=?', String(pay.id), order.id);
  run('DELETE FROM cart WHERE user_id=? AND product_id IN (SELECT id FROM products WHERE store_id=?)', uid, st.id); run('DELETE FROM cart_cpn WHERE user_id=? AND store_id=?', uid, st.id);
  const emb = new EmbedBuilder().setColor(0x00b1ea).setTitle(`🧾 Pedido #${order.id}`)
    .setDescription(`${items.map(x => `**${x.qty}x** ${x.name}`).join('\n')}\n\nTotal: **${brl(c.total)}**${c.coupon ? ` (cupom ${c.coupon.code})` : ''}\nEscaneie o QR ou use o PIX copia e cola. Expira em 30 min.`).setImage('attachment://qr.png');
  await i.editReply({ content: '```' + td.qr_code + '```', embeds: [emb], files: [new AttachmentBuilder(Buffer.from(td.qr_code_base64, 'base64'), { name: 'qr.png' })] });
  notify(st, 'payment_created', order, [{ embeds: [new EmbedBuilder().setColor(0x00b1ea).setTitle(`🧾 Pagamento gerado #${order.id}`).setDescription(`${order.product_name}\n${brl(order.amount)} — <@${uid}>`)] }], { items });
}
async function approve(id) {
  if (!run("UPDATE orders SET status='paid', paid_at=? WHERE id=? AND status='pending'", now(), id).changes) return;
  const o = one('SELECT * FROM orders WHERE id=?', id), st = storeId(o.store_id), items = JSON.parse(o.items || '[]');
  let text = '', missing = false;
  db.transaction(() => {
    for (const it of items) {
      const p = one('SELECT * FROM products WHERE id=?', it.id); text += `**${it.qty}x ${it.name}**\n`;
      if (p?.mode === 'keys') {
        const ks = all('SELECT * FROM stock_keys WHERE product_id=? AND sold_order IS NULL ORDER BY id LIMIT ?', it.id, it.qty);
        ks.forEach(k => run('UPDATE stock_keys SET sold_order=? WHERE id=?', id, k.id));
        if (ks.length < it.qty) missing = true;
        text += ks.length ? '```\n' + ks.map(k => k.value).join('\n') + '\n```\n' : '⚠️ Sem chave disponível, fale com o vendedor.\n';
        if (p.content) text += p.content + '\n';
      } else { text += (p?.content || 'Fale com o vendedor.') + '\n'; if (p && p.stock > 0) run('UPDATE products SET stock=MAX(0,stock-?) WHERE id=?', it.qty, it.id); }
      text += '\n';
    }
  })();
  run('UPDATE orders SET delivery=? WHERE id=?', text, id);
  const cost = items.reduce((a, it) => a + (one('SELECT cost FROM products WHERE id=?', it.id)?.cost || 0) * it.qty, 0);
  run('UPDATE orders SET cost=?, fee=? WHERE id=?', cost, Math.round(o.amount * (st.fee_percent || 0)) / 100, id);
  if (o.coupon) run('UPDATE store_coupons SET uses_left=uses_left-1 WHERE store_id=? AND code=? AND uses_left>0', o.store_id, o.coupon);
  await notify(st, 'approved', o, [{ embeds: [new EmbedBuilder().setColor(0x2ecc71).setTitle(`✅ Pagamento aprovado #${id}`).setDescription(`${o.product_name}\n${brl(o.amount)} — <@${o.user_id}>`)] }], { items });
  const ok = await deliverOrder(st, id, items);
  if (st.customer_role) { try { await (await (await client.guilds.fetch(st.guild_id)).members.fetch(o.user_id)).roles.add(st.customer_role); } catch {} }
  items.forEach(it => updatePanels(it.id));
  await logChannel(st, `💰 Venda #${id} — ${o.product_name} — ${brl(o.amount)} (<@${o.user_id}>)${ok ? '' : ' ⚠️ entrega não chegou, use /entregar ou o site'}${missing ? ' ⚠️ FALTOU CHAVE!' : ''}`);
}
async function deliverOrder(st, id, items) {
  const o = one('SELECT * FROM orders WHERE id=?', id);
  const msgs = [{ embeds: [new EmbedBuilder().setColor(0x2ecc71).setTitle('📦 Sua entrega').setDescription(`Pedido **#${o.id}** — ${st.name}`)] }, ...chunks(o.delivery || 'Fale com o vendedor.').map(c => ({ content: c }))];
  const ok = await notify(st, 'delivered', o, msgs, { items: items || JSON.parse(o.items || '[]'), secret: true });
  if (ok) run('UPDATE orders SET delivered=1 WHERE id=?', id);
  return ok;
}

/* ---------- Comandos ---------- */
const SC = () => new SlashCommandBuilder();
const cmds = [
  SC().setName('produto_add').setDescription('Adicionar produto').addStringOption(o => o.setName('nome').setDescription('Nome').setRequired(true)).addNumberOption(o => o.setName('preco').setDescription('Preço R$').setRequired(true))
    .addIntegerOption(o => o.setName('categoria').setDescription('ID da categoria')).addStringOption(o => o.setName('descricao').setDescription('Descrição')).addStringOption(o => o.setName('conteudo').setDescription('Entrega fixa (vazio = chaves)')),
  SC().setName('produtos').setDescription('Listar produtos'),
  SC().setName('produto_del').setDescription('Remover produto').addIntegerOption(o => o.setName('id').setDescription('ID').setRequired(true)),
  SC().setName('categoria_add').setDescription('Criar categoria').addStringOption(o => o.setName('nome').setDescription('Nome').setRequired(true)).addStringOption(o => o.setName('emoji').setDescription('Emoji')),
  SC().setName('categorias').setDescription('Listar categorias'),
  SC().setName('categoria_del').setDescription('Remover categoria').addIntegerOption(o => o.setName('id').setDescription('ID').setRequired(true)),
  SC().setName('chaves').setDescription('Adicionar chaves/tokens ao estoque').addIntegerOption(o => o.setName('produto').setDescription('ID do produto').setRequired(true)),
  SC().setName('cupom_add').setDescription('Criar cupom').addStringOption(o => o.setName('codigo').setDescription('Código').setRequired(true)).addNumberOption(o => o.setName('porcentagem').setDescription('% desconto').setRequired(true)).addIntegerOption(o => o.setName('usos').setDescription('Usos')),
  SC().setName('cupons').setDescription('Listar cupons'),
  SC().setName('cupom_del').setDescription('Remover cupom').addStringOption(o => o.setName('codigo').setDescription('Código').setRequired(true)),
  SC().setName('painel_produto').setDescription('Postar painel de produto aqui').addIntegerOption(o => o.setName('id').setDescription('ID do produto').setRequired(true)),
  SC().setName('painel_categoria').setDescription('Postar painel de categoria aqui').addIntegerOption(o => o.setName('id').setDescription('ID da categoria').setRequired(true)),
  SC().setName('vendas').setDescription('Resumo de vendas'), SC().setName('clientes').setDescription('Top clientes'),
  SC().setName('entregar').setDescription('Reenviar entrega').addIntegerOption(o => o.setName('pedido').setDescription('ID do pedido').setRequired(true)),
  SC().setName('dm_enviar').setDescription('Disparo manual / suporte').addStringOption(o => o.setName('mensagem').setDescription('Texto').setRequired(true))
    .addStringOption(o => o.setName('alvo').setDescription('Alvo (vazio = padrão da loja)').addChoices({ name: 'Comprador (informe o pedido)', value: 'buyer' }, { name: 'Dono', value: 'owner' }, { name: 'Staff', value: 'staff' }, { name: 'Usuário', value: 'user' }))
    .addIntegerOption(o => o.setName('pedido').setDescription('ID do pedido')).addUserOption(o => o.setName('usuario').setDescription('Usuário')),
  SC().setName('limpar').setDescription('Apagar mensagens').addIntegerOption(o => o.setName('quantidade').setDescription('1 a 100').setRequired(true).setMinValue(1).setMaxValue(100)),
].map(c => c.setDefaultMemberPermissions(PermissionFlagsBits.Administrator).toJSON());
const registerCmds = (gid) => new REST({ version: '10' }).setToken(E.DISCORD_TOKEN).put(Routes.applicationGuildCommands(E.CLIENT_ID, String(gid)), { body: cmds }).catch(e => console.error('cmds', gid, e.message));

client.on('interactionCreate', async (i) => {
  try {
    const uid = i.user.id, st = i.guildId ? storeBy(i.guildId) : storeId(testStore.get(uid));
    if (!st) return i.reply({ content: '❌ Este servidor não tem loja cadastrada.', flags: EPH });
    const sid = st.id;
    if (i.isChatInputCommand()) {
      if (!isOwner(st, uid)) return i.reply({ content: '❌ Só o dono da loja usa isso.', flags: EPH });
      const g = (n) => i.options.get(n)?.value, r = (c) => i.reply({ content: c, flags: EPH });
      switch (i.commandName) {
        case 'produto_add': { const f = !!g('conteudo'); const x = run('INSERT INTO products(store_id,name,description,price,content,category_id,mode) VALUES(?,?,?,?,?,?,?)', sid, g('nome'), g('descricao') || '', g('preco'), g('conteudo') || '', g('categoria') || null, f ? 'fixed' : 'keys'); return r(`✅ Produto #${x.lastInsertRowid}.${f ? '' : ' Use /chaves para o estoque.'}`); }
        case 'produtos': return r(all('SELECT * FROM products WHERE store_id=?', sid).map(p => { const s = stockOf(p); return `#${p.id} • ${p.name} • ${brl(p.price)} • estoque ${s < 0 ? '∞' : s}${p.active ? '' : ' (off)'}`; }).join('\n') || 'Nenhum.');
        case 'produto_del': run('DELETE FROM products WHERE id=? AND store_id=?', g('id'), sid); return r('🗑️ Removido.');
        case 'categoria_add': return r(`✅ Categoria #${run('INSERT INTO categories(store_id,name,emoji) VALUES(?,?,?)', sid, g('nome'), g('emoji') || '').lastInsertRowid}`);
        case 'categorias': return r(all('SELECT * FROM categories WHERE store_id=?', sid).map(c => `#${c.id} • ${c.emoji} ${c.name}`).join('\n') || 'Nenhuma.');
        case 'categoria_del': run('DELETE FROM categories WHERE id=? AND store_id=?', g('id'), sid); run('UPDATE products SET category_id=NULL WHERE category_id=? AND store_id=?', g('id'), sid); return r('🗑️ Removida.');
        case 'chaves': if (!one('SELECT id FROM products WHERE id=? AND store_id=?', g('produto'), sid)) return r('❌ Produto não existe.');
          return i.showModal(new ModalBuilder().setCustomId('keys:' + g('produto')).setTitle('Adicionar chaves').addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('k').setLabel('Uma chave por linha').setStyle(TextInputStyle.Paragraph).setRequired(true))));
        case 'cupom_add': run('INSERT OR REPLACE INTO store_coupons(store_id,code,percent,uses_left) VALUES(?,?,?,?)', sid, g('codigo').toUpperCase(), g('porcentagem'), g('usos') ?? -1); return r('✅ Cupom criado.');
        case 'cupons': return r(all('SELECT * FROM store_coupons WHERE store_id=?', sid).map(c => `${c.code} • ${c.percent}% • usos ${c.uses_left < 0 ? '∞' : c.uses_left}`).join('\n') || 'Nenhum.');
        case 'cupom_del': run('DELETE FROM store_coupons WHERE store_id=? AND code=?', sid, g('codigo').toUpperCase()); return r('🗑️ Removido.');
        case 'painel_produto': return r((await postProduct(i.channel, g('id'), sid)) ? '✅ Postado.' : '❌ Produto não existe.');
        case 'painel_categoria': return r((await postCategory(i.channel, g('id'), sid)) ? '✅ Postado.' : '❌ Categoria sem produtos ativos.');
        case 'vendas': { const t = one("SELECT COUNT(*) n, COALESCE(SUM(amount),0) t FROM orders WHERE status='paid' AND store_id=?", sid); const h = one("SELECT COUNT(*) n, COALESCE(SUM(amount),0) t FROM orders WHERE status='paid' AND store_id=? AND paid_at>?", sid, now() - 864e5); return r(`💰 Total: **${brl(t.t)}** (${t.n})\n📅 24h: **${brl(h.t)}** (${h.n})`); }
        case 'clientes': return r(all("SELECT user_id, COUNT(*) n, SUM(amount) t FROM orders WHERE status='paid' AND store_id=? GROUP BY user_id ORDER BY t DESC LIMIT 15", sid).map((c, k) => `${k + 1}. <@${c.user_id}> — ${c.n} compras — ${brl(c.t)}`).join('\n') || 'Sem clientes.');
        case 'entregar': { const o = one('SELECT * FROM orders WHERE id=? AND store_id=?', g('pedido'), sid); if (!o || o.status !== 'paid') return r('❌ Pedido não pago.'); await i.deferReply({ flags: EPH }); return i.editReply((await deliverOrder(st, o.id)) ? '✅ Reenviado.' : '❌ Não consegui entregar (DM fechada e sem fallback).'); }
        case 'dm_enviar': {
          const o = g('pedido') ? one('SELECT * FROM orders WHERE id=? AND store_id=?', g('pedido'), sid) : null;
          let targets, custom = '';
          if (g('alvo')) { targets = g('alvo') === 'user' ? ['custom'] : [g('alvo')]; if (g('alvo') === 'user') custom = i.options.getUser('usuario')?.id || ''; }
          else { const c = dmCfg(st, 'support'); if (!c.on) return r('❌ DM de suporte está desligada nesta loja.'); targets = c.targets; custom = c.custom; }
          if (targets.includes('buyer') && !o) return r('❌ Informe o pedido para falar com o comprador.');
          await i.deferReply({ flags: EPH }); const x = await manualDM(st, { targets, order: o, custom, text: g('mensagem') });
          return i.editReply(`📨 ${x.sent}/${x.total} enviados.`);
        }
        case 'limpar': await i.deferReply({ flags: EPH }); return i.editReply(`🧹 ${(await i.channel.bulkDelete(g('quantidade'), true)).size} apagadas.`);
      }
      return;
    }
    if (i.isStringSelectMenu() && i.customId === 'cat') {
      if (!live(st)) return i.reply({ content: LOCK, flags: EPH });
      const p = one('SELECT * FROM products WHERE id=? AND store_id=?', i.values[0], sid);
      return p ? i.reply({ embeds: [productEmbed(p)], components: [productRow(p)], flags: EPH }) : i.reply({ content: '❌ Indisponível.', flags: EPH });
    }
    if (i.isButton()) {
      const [a, x] = i.customId.split(':');
      if (a === 'claim') {
        const o = one('SELECT * FROM orders WHERE id=? AND store_id=?', x, sid);
        if (!o || o.user_id !== uid || o.status !== 'paid') return i.reply({ content: '❌ Esta entrega não é sua.', flags: EPH });
        const parts = chunks(o.delivery || ''); await i.reply({ content: parts.shift() || 'Fale com o vendedor.', flags: EPH });
        for (const c of parts) await i.followUp({ content: c, flags: EPH }); run('UPDATE orders SET delivered=1 WHERE id=?', o.id); return;
      }
      if (!live(st)) return i.reply({ content: LOCK, flags: EPH });
      if (a === 'add') {
        const p = one('SELECT * FROM products WHERE id=? AND store_id=? AND active=1', x, sid);
        if (!p) return i.reply({ content: '❌ Indisponível.', flags: EPH });
        const cur = one('SELECT qty FROM cart WHERE user_id=? AND product_id=?', uid, p.id)?.qty || 0;
        if (avail(p) < cur + 1) return i.reply({ content: '❌ Sem estoque suficiente.', flags: EPH });
        run('INSERT INTO cart(user_id,product_id,qty) VALUES(?,?,1) ON CONFLICT(user_id,product_id) DO UPDATE SET qty=qty+1', uid, p.id);
        return i.reply({ ...cartView(uid, sid), flags: EPH });
      }
      if (a === 'cart') return i.reply({ ...cartView(uid, sid), flags: EPH });
      if (a === 'demo') { const p = one('SELECT * FROM products WHERE id=? AND store_id=?', x, sid); if (!p) return; const e = new EmbedBuilder().setColor(0xf1c40f).setTitle('👁️ Demonstração — ' + p.name).setDescription(p.demo_text || 'Veja a imagem abaixo.'); if (p.demo_image) e.setImage(p.demo_image); return i.reply({ embeds: [e], flags: EPH }); }
      if (a === 'cpn') return i.showModal(new ModalBuilder().setCustomId('cpm').setTitle('Cupom de desconto').addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('code').setLabel('Código do cupom').setStyle(TextInputStyle.Short).setRequired(true))));
      if (a === 'pay') { await i.deferReply({ flags: EPH }); return checkout(i, st); }
      if (a === 'clr') { run('DELETE FROM cart WHERE user_id=? AND product_id IN (SELECT id FROM products WHERE store_id=?)', uid, sid); run('DELETE FROM cart_cpn WHERE user_id=? AND store_id=?', uid, sid); return i.update(cartView(uid, sid)); }
    }
    if (i.isModalSubmit()) {
      if (i.customId === 'cpm') {
        const code = i.fields.getTextInputValue('code').trim().toUpperCase(), c = one('SELECT * FROM store_coupons WHERE store_id=? AND code=? AND active=1', sid, code);
        if (!c || c.uses_left === 0) return i.reply({ content: '❌ Cupom inválido ou esgotado.', flags: EPH });
        run('INSERT OR REPLACE INTO cart_cpn VALUES(?,?,?)', uid, sid, code); return i.update(cartView(uid, sid));
      }
      if (i.customId.startsWith('keys:') && isOwner(st, uid)) {
        const pid = Number(i.customId.split(':')[1]); if (!one('SELECT id FROM products WHERE id=? AND store_id=?', pid, sid)) return;
        const lines = i.fields.getTextInputValue('k').split('\n').map(s => s.trim()).filter(Boolean);
        lines.forEach(v => run('INSERT INTO stock_keys(product_id,value) VALUES(?,?)', pid, v)); run("UPDATE products SET mode='keys' WHERE id=?", pid); updatePanels(pid);
        return i.reply({ content: `✅ ${lines.length} chaves adicionadas.`, flags: EPH });
      }
    }
  } catch (e) {
    console.error(e);
    try { (i.deferred || i.replied) ? await i.editReply({ content: '❌ Erro.' }) : await i.reply({ content: '❌ Erro.', flags: EPH }); } catch {}
  }
});
client.once('ready', async () => { console.log('Bot online:', client.user.tag); for (const s of all('SELECT guild_id FROM stores WHERE guild_id IS NOT NULL')) await registerCmds(s.guild_id); });

setInterval(async () => {
  for (const o of all("SELECT * FROM orders WHERE status='pending' AND mp_id IS NOT NULL AND created_at>?", now() - 864e5)) {
    try {
      const st = storeId(o.store_id), p = await mp('/v1/payments/' + o.mp_id, st.mp_token);
      if (p.status === 'approved') await approve(o.id);
      else if (['cancelled', 'expired', 'rejected'].includes(p.status)) run("UPDATE orders SET status='cancelled' WHERE id=? AND status='pending'", o.id);
    } catch {}
  }
}, 30000);

/* ---------- Site / API ---------- */
const app = express();
app.use(express.json({ limit: '10mb' }));
app.get('/health', (_, r) => r.send('ok'));
app.post('/webhook/mp', async (req, res) => {
  res.sendStatus(200);
  try {
    const st = storeId(req.query.s), id = req.body?.data?.id || req.query['data.id'] || req.query.id; if (!st || !id) return;
    const p = await mp('/v1/payments/' + id, st.mp_token), o = p.external_reference && one('SELECT * FROM orders WHERE id=?', Number(p.external_reference));
    if (p.status === 'approved' && o && o.store_id === st.id) await approve(o.id); // pagamento só aprova pedido da própria loja
  } catch (e) { console.error(e); }
});
app.use('/uploads', express.static(db.dir + '/uploads'));
const TOKEN = crypto.createHash('sha256').update((E.ADMIN_PASSWORD || '') + (E.SESSION_SECRET || '')).digest('hex');
app.post('/api/login', (req, res) => (E.ADMIN_PASSWORD && req.body.password === E.ADMIN_PASSWORD) ? res.json({ token: TOKEN }) : res.status(401).json({ error: 'senha' }));
app.use('/api', (req, res, next) => req.headers.authorization === 'Bearer ' + TOKEN ? next() : res.status(401).json({ error: 'auth' }));

// lojas
const SF = ['name', 'guild_id', 'owner_id', 'staff_ids', 'license_status', 'license_until', 'log_channel', 'customer_role', 'fallback', 'fallback_channel', 'ticket_category', 'dm_json', 'fee_percent'];
const sv = (b) => [String(b.name || 'Loja'), b.guild_id ? String(b.guild_id).trim() : null, b.owner_id || '', b.staff_ids || '', ['active', 'suspended', 'expired'].includes(b.license_status) ? b.license_status : 'active',
  b.license_until ? +b.license_until : null, b.log_channel || '', b.customer_role || '', ['channel', 'ticket', 'none'].includes(b.fallback) ? b.fallback : 'channel', b.fallback_channel || '', b.ticket_category || '', typeof b.dm_json === 'string' ? b.dm_json : JSON.stringify(b.dm_json || {}), b.fee_percent === '' || b.fee_percent == null ? 0.99 : +b.fee_percent];
const pub = (s) => ({ ...s, mp_token: '', mp_set: !!s.mp_token });
app.get('/api/stores', (_, res) => res.json(all('SELECT * FROM stores ORDER BY id').map(pub)));
app.post('/api/stores', (req, res) => {
  try {
    const id = run(`INSERT INTO stores(${SF},mp_token,created_at) VALUES(${SF.map(() => '?')},?,?)`, ...sv(req.body), (req.body.mp_token || '').trim(), now()).lastInsertRowid;
    if (req.body.guild_id) registerCmds(req.body.guild_id); res.json({ id });
  } catch (e) { res.status(400).json({ error: String(e.message).includes('UNIQUE') ? 'guild_id já usado por outra loja' : e.message }); }
});
app.put('/api/stores/:id', (req, res) => {
  try {
    run(`UPDATE stores SET ${SF.map(f => f + '=?')} WHERE id=?`, ...sv(req.body), req.params.id);
    if (req.body.mp_token) run('UPDATE stores SET mp_token=? WHERE id=?', req.body.mp_token.trim(), req.params.id);
    if (req.body.guild_id) registerCmds(req.body.guild_id); res.json({ ok: 1 });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/upload', (req, res) => {
  const m = /^data:image\/(png|jpe?g|webp|gif);base64,(.+)$/.exec(req.body.data || '');
  if (!m) return res.status(400).json({ error: 'imagem inválida' });
  const f = crypto.randomBytes(8).toString('hex') + '.' + m[1].replace('jpeg', 'jpg');
  fs.writeFileSync(db.dir + '/uploads/' + f, Buffer.from(m[2], 'base64')); res.json({ url: BASE() + '/uploads/' + f });
});
// ---------- Financeiro (store=all | id) ----------
const finQ = (req) => {
  const q = req.query, ids = (q.store === 'all' ? all('SELECT id FROM stores').map(s => s.id) : [Number(q.store)]).filter(Number.isFinite);
  return { ids, ph: ids.map(() => '?').join(',') || 'NULL',
    from: q.from ? new Date(q.from + 'T00:00:00-03:00').getTime() : 0, to: q.to ? new Date(q.to + 'T23:59:59-03:00').getTime() : now() + 864e5 };
};
app.get('/api/finance', (req, res) => {
  const { ids, ph, from, to } = finQ(req), a = [...ids, from, to];
  const w = `status='paid' AND store_id IN (${ph}) AND paid_at BETWEEN ? AND ?`;
  const t = one(`SELECT COUNT(*) n, COALESCE(SUM(amount),0) gross, COALESCE(SUM(fee),0) fee, COALESCE(SUM(cost),0) cost FROM orders WHERE ${w}`, ...a);
  const fmt = req.query.group === 'month' ? '%Y-%m' : '%Y-%m-%d';
  res.json({ n: t.n, gross: t.gross, fee: t.fee, cost: t.cost, net: t.gross - t.fee - t.cost, avg: t.n ? t.gross / t.n : 0,
    series: all(`SELECT strftime('${fmt}',(paid_at/1000)-10800,'unixepoch') d, COUNT(*) n, SUM(amount) gross, SUM(amount-fee-cost) net FROM orders WHERE ${w} GROUP BY d ORDER BY d`, ...a),
    stores: all(`SELECT o.store_id id, s.name, COUNT(*) n, SUM(o.amount) gross, SUM(o.amount-o.fee-o.cost) net FROM orders o JOIN stores s ON s.id=o.store_id WHERE o.${w.replace(/(status|store_id|paid_at)/g, 'o.$1').replace('o.o.', 'o.')} GROUP BY o.store_id`, ...a),
    pending: one(`SELECT COUNT(*) n, COALESCE(SUM(amount),0) t FROM orders WHERE status='pending' AND store_id IN (${ph})`, ...ids) });
});
app.get('/api/finance/orders', (req, res) => {
  const { ids, ph, from, to } = finQ(req), st = req.query.status, f = st && st !== 'all';
  res.json(all(`SELECT o.*, s.name store_name, (o.amount-o.fee-o.cost) net FROM orders o JOIN stores s ON s.id=o.store_id WHERE o.store_id IN (${ph}) AND o.created_at BETWEEN ? AND ? ${f ? 'AND o.status=?' : ''} ORDER BY o.id DESC LIMIT 500`, ...ids, from, to, ...(f ? [st] : [])));
});
// tudo abaixo é isolado por loja (header X-Store)
app.use('/api', (req, res, next) => { req.st = storeId(req.headers['x-store']); req.st ? next() : res.status(400).json({ error: 'loja' }); });
const SID = (req) => req.st.id;
app.get('/api/stats', (req, res) => {
  const s = SID(req), q = (w, ...a) => one(`SELECT COUNT(*) n, COALESCE(SUM(amount),0) t FROM orders WHERE status='paid' AND store_id=? ${w}`, s, ...a);
  res.json({ total: q('').t, vendas: q('').n, hoje: q('AND paid_at>?', now() - 864e5).t, mes: q('AND paid_at>?', now() - 30 * 864e5).t,
    pendentes: one("SELECT COUNT(*) n FROM orders WHERE status='pending' AND store_id=?", s).n, clientes: one("SELECT COUNT(DISTINCT user_id) n FROM orders WHERE status='paid' AND store_id=?", s).n });
});
app.get('/api/categories', (req, res) => res.json(all('SELECT * FROM categories WHERE store_id=? ORDER BY id', SID(req))));
app.post('/api/categories', (req, res) => { const b = req.body; res.json({ id: run('INSERT INTO categories(store_id,name,emoji,image) VALUES(?,?,?,?)', SID(req), b.name, b.emoji || '', b.image || '').lastInsertRowid }); });
app.put('/api/categories/:id', (req, res) => { const b = req.body; run('UPDATE categories SET name=?,emoji=?,image=? WHERE id=? AND store_id=?', b.name, b.emoji || '', b.image || '', req.params.id, SID(req)); res.json({ ok: 1 }); });
app.delete('/api/categories/:id', (req, res) => { run('DELETE FROM categories WHERE id=? AND store_id=?', req.params.id, SID(req)); run('UPDATE products SET category_id=NULL WHERE category_id=? AND store_id=?', req.params.id, SID(req)); res.json({ ok: 1 }); });
const PF = ['name', 'description', 'price', 'content', 'stock', 'active', 'category_id', 'image', 'demo_text', 'demo_image', 'mode', 'dm_json', 'cost'];
const pv = (b) => [b.name, b.description || '', +b.price, b.content || '', b.stock === '' || b.stock == null ? -1 : +b.stock, (b.active === false || b.active === 0) ? 0 : 1, b.category_id ? +b.category_id : null, b.image || '', b.demo_text || '', b.demo_image || '', b.mode === 'keys' ? 'keys' : 'fixed', typeof b.dm_json === 'string' ? b.dm_json : JSON.stringify(b.dm_json || {}), +b.cost || 0];
const mine = (req, pid) => one('SELECT * FROM products WHERE id=? AND store_id=?', pid, SID(req));
app.get('/api/products', (req, res) => res.json(all('SELECT * FROM products WHERE store_id=? ORDER BY id DESC', SID(req)).map(p => ({ ...p, estoque: stockOf(p) }))));
app.post('/api/products', (req, res) => res.json({ id: run(`INSERT INTO products(store_id,${PF}) VALUES(?,${PF.map(() => '?')})`, SID(req), ...pv(req.body)).lastInsertRowid }));
app.put('/api/products/:id', (req, res) => { run(`UPDATE products SET ${PF.map(f => f + '=?')} WHERE id=? AND store_id=?`, ...pv(req.body), req.params.id, SID(req)); updatePanels(req.params.id); res.json({ ok: 1 }); });
app.delete('/api/products/:id', (req, res) => { run('DELETE FROM products WHERE id=? AND store_id=?', req.params.id, SID(req)); res.json({ ok: 1 }); });
app.get('/api/keys/:pid', (req, res) => {
  if (!mine(req, req.params.pid)) return res.json({ free: [], freeCount: 0, sold: 0 });
  res.json({ free: all('SELECT id,value FROM stock_keys WHERE product_id=? AND sold_order IS NULL ORDER BY id LIMIT 300', req.params.pid),
    freeCount: one('SELECT COUNT(*) n FROM stock_keys WHERE product_id=? AND sold_order IS NULL', req.params.pid).n, sold: one('SELECT COUNT(*) n FROM stock_keys WHERE product_id=? AND sold_order IS NOT NULL', req.params.pid).n });
});
app.post('/api/keys', (req, res) => {
  if (!mine(req, req.body.product_id)) return res.status(404).json({ error: 'produto' });
  const lines = String(req.body.text || '').split('\n').map(s => s.trim()).filter(Boolean);
  lines.forEach(v => run('INSERT INTO stock_keys(product_id,value) VALUES(?,?)', req.body.product_id, v)); run("UPDATE products SET mode='keys' WHERE id=?", req.body.product_id);
  updatePanels(req.body.product_id); res.json({ added: lines.length });
});
app.delete('/api/keys/:id', (req, res) => {
  const k = one('SELECT k.* FROM stock_keys k JOIN products p ON p.id=k.product_id WHERE k.id=? AND p.store_id=?', req.params.id, SID(req));
  if (k) { run('DELETE FROM stock_keys WHERE id=? AND sold_order IS NULL', k.id); updatePanels(k.product_id); } res.json({ ok: 1 });
});
app.get('/api/coupons', (req, res) => res.json(all('SELECT * FROM store_coupons WHERE store_id=?', SID(req))));
app.post('/api/coupons', (req, res) => { const b = req.body; run('INSERT OR REPLACE INTO store_coupons(store_id,code,percent,uses_left) VALUES(?,?,?,?)', SID(req), String(b.code).toUpperCase(), +b.percent, b.uses === '' || b.uses == null ? -1 : +b.uses); res.json({ ok: 1 }); });
app.delete('/api/coupons/:code', (req, res) => { run('DELETE FROM store_coupons WHERE store_id=? AND code=?', SID(req), req.params.code); res.json({ ok: 1 }); });
app.get('/api/orders', (req, res) => res.json(all('SELECT * FROM orders WHERE store_id=? ORDER BY id DESC LIMIT 300', SID(req))));
app.get('/api/customers', (req, res) => res.json(all("SELECT user_id, MAX(username) username, COUNT(*) compras, SUM(amount) total, MAX(paid_at) ultima FROM orders WHERE status='paid' AND store_id=? GROUP BY user_id ORDER BY total DESC", SID(req))));
app.post('/api/orders/:id/resend', async (req, res) => { const o = one('SELECT * FROM orders WHERE id=? AND store_id=?', req.params.id, SID(req)); res.json({ ok: o?.status === 'paid' ? await deliverOrder(req.st, o.id) : false }); });
app.post('/api/orders/:id/approve', async (req, res) => { if (one('SELECT id FROM orders WHERE id=? AND store_id=?', req.params.id, SID(req))) await approve(Number(req.params.id)); res.json({ ok: 1 }); });
app.post('/api/post', async (req, res) => {
  try {
    const ch = await client.channels.fetch(req.body.channelId);
    if (ch.guildId !== req.st.guild_id) return res.json({ ok: false, error: 'canal de outro servidor' });
    res.json({ ok: req.body.type === 'category' ? await postCategory(ch, req.body.id, SID(req)) : await postProduct(ch, req.body.id, SID(req)) });
  } catch { res.json({ ok: false }); }
});
app.post('/api/dm', async (req, res) => {
  const b = req.body, o = b.order_id ? one('SELECT * FROM orders WHERE id=? AND store_id=?', b.order_id, SID(req)) : null;
  if (b.targets?.includes('buyer') && !o) return res.json({ error: 'informe um pedido válido' });
  res.json(await manualDM(req.st, { targets: b.targets || [], order: o, custom: b.custom || '', text: String(b.text || '').slice(0, 1900) }));
});

require('./showcase')(app, { db, one, all, run, client, ownerOf, brl, now, dmCfg, notify, deliverOrder, createPix, testStore });

app.use(express.static(__dirname + '/public'));
app.listen(process.env.PORT || 3000, () => console.log('Site ativo'));
client.login(E.DISCORD_TOKEN);
