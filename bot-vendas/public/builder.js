/* Troca rápida de loja, criação em tempo real, Vitrine Builder e testes */
const _css = document.createElement('style');
_css.textContent = `.mdl{position:fixed;inset:0;background:#000a;z-index:20;display:flex;align-items:center;justify-content:center;padding:12px;overflow:auto}.mbox{max-width:720px;width:100%;max-height:92vh;overflow:auto}
.vb{display:grid;grid-template-columns:1fr 1fr;gap:16px}@media(max-width:850px){.vb{grid-template-columns:1fr}}.vb label{color:var(--mt);font-size:12px;display:block;margin:8px 0 3px}
.dmsg{display:flex;gap:10px;background:#313338;border-radius:8px;padding:14px;color:#dbdee1;font-family:system-ui}.dav{width:38px;height:38px;border-radius:50%;background:var(--ac);display:flex;align-items:center;justify-content:center;font-size:18px}
.dbot{background:#5865f2;color:#fff;font-size:10px;padding:1px 5px;border-radius:4px}.de{position:relative;background:#2b2d31;border-left:4px solid;border-radius:4px;padding:10px 14px;margin-top:6px;max-width:520px}
.dt{font-weight:700;margin-bottom:4px}.dd{white-space:pre-wrap;font-size:14px;overflow-wrap:anywhere}.dimg{max-width:100%;border-radius:4px;margin-top:8px;display:block}.dth{float:right;width:64px;height:64px;object-fit:cover;border-radius:4px;margin-left:10px}.dft{font-size:12px;color:#949ba4;margin-top:8px}
.dsel{background:#1e1f22;border-radius:4px;padding:9px 12px;margin-top:8px;max-width:520px;font-size:14px;color:#b5bac1}.dopts{background:#2b2d31;border:1px solid #1e1f22;border-radius:4px;max-width:520px;margin-top:2px}.dopts div{padding:7px 12px;font-size:13px}.dopts small{color:#949ba4}
.dbtn{display:inline-block;background:#5865f2;color:#fff;padding:6px 14px;border-radius:4px;margin-top:8px;font-size:14px}.dwarn{color:#faa61a;margin-top:8px;font-size:13px}
.bd{display:inline-block;background:#2a2f3a;border-radius:6px;padding:4px 8px;margin:3px 3px 0 0;font-size:12px}.bd.on{background:#1d4d33}.tag.test{background:#2d3a5a}`;
document.head.append(_css);
const DEF = { payment_created: { on: false, targets: ['owner'] }, approved: { on: true, targets: ['owner'] }, delivered: { on: true, targets: ['buyer'] }, support: { on: true, targets: ['owner'] } };
const DMT = { buyer: 'comprador', owner: 'dono', staff: 'staff', custom: 'IDs' };
const mdx = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`(.+?)`/g, '<code>$1</code>').replace(/\*(.+?)\*/g, '<i>$1</i>');
const blankV = () => ({ id: '', name: 'Nova vitrine', title: '', description: '', color: '#5865f2', image: '', thumbnail: '', footer: '', product_ids: [] });
let VS = blankV(), VSL = [], CHN = { ok: false, channels: [] };

/* ---------- Nova loja (modal) ---------- */
function newStore() {
  const sel = (id, v) => `<select id=${id}>${[['off', 'Desligada'], ['buyer', 'Comprador'], ['owner', 'Dono'], ['both', 'Comprador + Dono']].map(x => `<option value=${x[0]} ${x[0] == v ? 'selected' : ''}>${x[1]}</option>`).join('')}</select>`;
  const d = document.createElement('div'); d.id = 'md'; d.className = 'mdl';
  d.innerHTML = `<div class="card mbox"><h3 style="margin-top:0">＋ Nova loja</h3><div class=f>
  <div><label>Nome</label><input id=nn placeholder="Vértice Store"></div><div><label>ID do servidor (guild_id)</label><input id=ng></div>
  <div><label>ID do dono (Discord)</label><input id=no></div><div><label>Token Mercado Pago</label><input id=nm type=password></div>
  <div><label>Taxa MP % (lucro)</label><input id=nf type=number step=0.01 value=0.99></div><div><label>Se a DM estiver fechada</label><select id=nb><option value=channel>Botão "Receber entrega"</option><option value=ticket>Ticket privado</option><option value=none>Nada</option></select></div></div>
  <h3>Regras de DM</h3><div class=f>${EV.map((e, i) => `<div><label>${EVN[e]}</label>${sel('nd_' + e, ['off', 'owner', 'buyer', 'owner'][i])}</div>`).join('')}</div>
  <button class=b onclick="createStore()">Criar e usar agora</button> <button class="b s" onclick="$('#md').remove()">Cancelar</button></div>`;
  document.body.append(d);
}
async function createStore() {
  const map = { off: { on: false, targets: [] }, buyer: { on: true, targets: ['buyer'] }, owner: { on: true, targets: ['owner'] }, both: { on: true, targets: ['buyer', 'owner'] } }, dm = {};
  EV.forEach(e => dm[e] = { ...map[$('#nd_' + e).value], custom: '' });
  if (!$('#nn').value.trim()) return alert('Informe o nome.');
  const r = await api('/stores', 'POST', { name: $('#nn').value, guild_id: $('#ng').value, owner_id: $('#no').value, mp_token: $('#nm').value, fee_percent: $('#nf').value, license_status: 'active', fallback: $('#nb').value, dm_json: dm });
  if (!r.id) return;
  $('#md').remove(); await loadStores(); SID = String(r.id); localStorage.sid = SID; $('#sel').value = SID;
  const c = await api('/channels');
  alert(c.ok ? `✅ Loja criada e ativa. Bot encontrado em "${c.guild}" — comandos já registrados.` : '⚠️ Loja criada, mas ' + c.error);
  go('vit');
}

/* ---------- Vitrine Builder ---------- */
const chOpts = () => CHN.channels.map(c => `<option value=${c.id}>#${esc(c.name)}</option>`).join('');
async function vit() {
  [P, VSL, CHN] = await Promise.all([api('/products'), api('/showcases'), api('/channels')]);
  VS = blankV();
  $('#m').innerHTML = `${CHN.ok ? '' : `<p style="color:#faa61a">⚠️ ${esc(CHN.error)}</p>`}<div class=vb><div>
  <div class=f><div><label>Vitrine salva</label><select id=vsel onchange="vload(this.value)"><option value="">➕ Nova vitrine</option>${VSL.map(v => `<option value=${v.id}>#${v.id} ${esc(v.name)}</option>`).join('')}</select></div><div><label>Nome interno</label><input id=vn oninput=rd()></div></div>
  <label>Título</label><input id=vt oninput=rd()><label>Descrição (Enter = quebra de linha • **negrito** • *itálico*)</label><textarea id=vd rows=6 oninput=rd()></textarea>
  <div class=f><div><label>Cor</label><input id=vc type=color oninput=rd()></div><div><label>Rodapé</label><input id=vf oninput=rd()></div></div>
  <div class=f><div><label>Imagem grande</label><input id=vi oninput=rd() placeholder="URL ou envie →"><input type=file accept="image/*" onchange="upv('vi',this)"></div>
  <div><label>Miniatura</label><input id=vth oninput=rd() placeholder="URL ou envie →"><input type=file accept="image/*" onchange="upv('vth',this)"></div></div>
  <label>Produtos da vitrine (máx. 25)</label><div class=card id=vp style="max-height:230px;overflow:auto">${P.filter(p => p.active).map(p => `<label class=chk style="display:flex;color:var(--tx);font-size:14px;margin:4px 0"><input type=checkbox value=${p.id} onchange=rd()> ${esc(p.name)} — ${brl(p.price)} (${p.estoque < 0 ? '∞' : p.estoque})</label>`).join('') || 'Cadastre produtos primeiro.'}</div><br>
  <button class=b onclick="saveV(true)">💾 Salvar</button> <button class="b d" onclick="delV()">Excluir</button></div>
  <div><h3 style="margin-top:0">Pré-visualização</h3><div id=pv></div><div id=dmb style="margin:8px 0"></div>
  <div class=card><h3 style="margin-top:0">🚀 Publicar</h3><div class=f><select id=pc>${chOpts()}</select><button class="b g" onclick="pub()">Publicar Vitrine</button></div></div><br>
  <div class=card><h3 style="margin-top:0">🧪 Testar antes de liberar</h3>
  <div class=f><select id=tm><option value=channel>Canal privado de teste</option><option value=dm>DM</option></select><select id=tc>${chOpts()}</select><input id=tu placeholder="ID p/ DM (vazio = dono)"></div><button class=b onclick="sendTest()">Enviar vitrine de teste</button><hr style="border-color:var(--bd)">
  <div class=f><select id=tp>${P.map(p => `<option value=${p.id}>${esc(p.name)} (${brl(p.price)})</option>`).join('')}</select><input id=tcp placeholder="Cupom (opcional)"><input id=tb placeholder="ID comprador (vazio = dono)"></div>
  <button class="b s" onclick="simBuy()">Simular compra + DMs</button> <button class="b s" onclick="testPix()">Gerar Pix de teste</button>
  <div id=tr style="margin-top:10px"></div></div></div></div>`;
  vfill();
}
function vfill() {
  $('#vn').value = VS.name; $('#vt').value = VS.title; $('#vd').value = VS.description; $('#vc').value = VS.color; $('#vf').value = VS.footer; $('#vi').value = VS.image; $('#vth').value = VS.thumbnail;
  document.querySelectorAll('#vp input').forEach(x => x.checked = VS.product_ids.includes(+x.value)); $('#vsel').value = VS.id; rd();
}
function vload(id) { const v = VSL.find(x => x.id == id); VS = v ? { ...v, product_ids: JSON.parse(v.product_ids || '[]') } : blankV(); vfill(); }
function rd() {
  VS.name = $('#vn').value; VS.title = $('#vt').value; VS.description = $('#vd').value; VS.color = $('#vc').value; VS.footer = $('#vf').value; VS.image = $('#vi').value; VS.thumbnail = $('#vth').value;
  VS.product_ids = [...document.querySelectorAll('#vp input:checked')].map(x => +x.value);
  const ps = P.filter(p => VS.product_ids.includes(p.id)), st = ST.find(s => s.id == SID), d = JSON.parse(st?.dm_json || '{}');
  const emb = `<div class=de style="border-left-color:${esc(VS.color)}">${VS.thumbnail ? `<img class=dth src="${esc(VS.thumbnail)}">` : ''}${VS.title ? `<div class=dt>${mdx(VS.title)}</div>` : ''}<div class=dd>${mdx(VS.description) || '<i style=opacity:.5>sem descrição</i>'}</div>${VS.image ? `<img class=dimg src="${esc(VS.image)}">` : ''}${VS.footer ? `<div class=dft>${esc(VS.footer)}</div>` : ''}</div>`;
  const sel = ps.length ? `<div class=dsel>Selecione um produto ▾</div><div class=dopts>${ps.map(p => `<div><b>${esc(p.name)}</b><br><small>${brl(p.price)} • estoque ${p.estoque < 0 ? '∞' : p.estoque}</small></div>`).join('')}</div><div class=dbtn>🧺 Carrinho</div>` : '<div class=dwarn>⚠️ Selecione ao menos 1 produto</div>';
  $('#pv').innerHTML = `<div class=dmsg><div class=dav>🛍️</div><div style=flex:1><div><b>${esc(st?.name || 'Loja')}</b> <span class=dbot>BOT</span></div>${emb}${sel}</div></div>`;
  $('#dmb').innerHTML = EV.map(e => {
    let c = { ...DEF[e], ...(d[e] || {}) }, ov = '';
    for (const p of ps) { const o = JSON.parse(p.dm_json || '{}')[e]; if (o) { c = { ...c, ...o }; ov = ` (override: ${esc(p.name)})`; break; } }
    return c.on ? `<span class="bd on">📩 ${EVN[e]} → ${(c.targets || []).map(x => DMT[x]).join(', ') || 'ninguém'}${ov}</span>` : `<span class=bd>🚫 ${EVN[e]} desligada${e == 'delivered' ? ' (vai p/ ticket/canal)' : ''}${ov}</span>`;
  }).join('');
}
function upv(id, inp) { const f = inp.files[0]; if (!f) return; const r = new FileReader(); r.onload = async () => { const j = await api('/upload', 'POST', { data: r.result }); if (j.url) { $('#' + id).value = j.url; rd(); } }; r.readAsDataURL(f); }
async function saveV(msg) {
  rd();
  if (VS.id) await api('/showcases/' + VS.id, 'PUT', VS); else { const r = await api('/showcases', 'POST', VS); if (!r.id) return 0; VS.id = r.id; VSL = await api('/showcases'); $('#vsel').innerHTML = `<option value="">➕ Nova vitrine</option>` + VSL.map(v => `<option value=${v.id}>#${v.id} ${esc(v.name)}</option>`).join(''); $('#vsel').value = VS.id; }
  if (msg) tr('💾 Vitrine salva.'); return VS.id;
}
function delV() { if (VS.id && confirm('Excluir vitrine?')) api('/showcases/' + VS.id, 'DELETE').then(vit); }
const tr = h => $('#tr').innerHTML = h;
async function pub() { if (!await saveV()) return; const r = await api('/showcases/' + VS.id + '/publish', 'POST', { channelId: $('#pc').value }); tr(r.ok ? `✅ Publicada! <a style=color:var(--ac) target=_blank href="${r.url}">abrir no Discord</a>` : '❌ ' + esc(r.error || 'falhou')); }
async function sendTest() { if (!await saveV()) return; const r = await api('/showcases/' + VS.id + '/test', 'POST', { mode: $('#tm').value, channelId: $('#tc').value, userId: $('#tu').value }); tr(r.ok ? '✅ Vitrine de teste enviada.' : '❌ ' + esc(r.error || 'falhou')); }
async function simBuy() {
  const r = await api('/test/purchase', 'POST', { product_id: $('#tp').value, coupon: $('#tcp').value, user_id: $('#tb').value }); if (r.error) return tr('❌ ' + esc(r.error));
  const fm = c => c.on ? `ligada → ${(c.targets || []).map(x => DMT[x]).join(', ')}` : 'desligada';
  tr(`🧪 Pedido de teste #${r.order} — <b>${brl(r.amount)}</b>${r.coupon ? ` (cupom ${esc(r.coupon)} −${r.percent}%)` : ''}<br>Entrega ao comprador: ${r.ok ? '✅ chegou' : '⚠️ não chegou (veja fallback/logs)'}<br><small>DM gerar pagamento: ${fm(r.dm.payment_created)} • aprovado: ${fm(r.dm.approved)} • entrega: ${fm(r.dm.delivered)}<br>Nada foi cobrado e o estoque não foi alterado.</small>`);
}
async function testPix() {
  const r = await api('/test/pix', 'POST', { product_id: $('#tp').value, coupon: $('#tcp').value }); if (r.error) return tr('❌ ' + esc(r.error));
  tr(`✅ Token do Mercado Pago OK — Pix de <b>${brl(r.amount)}</b> gerado.<br><img src="data:image/png;base64,${r.qr_base64}" style="width:180px;background:#fff;padding:6px;border-radius:8px;margin:8px 0"><br><textarea rows=3 readonly onclick=this.select()>${esc(r.qr)}</textarea><br><small>⚠️ Só teste de geração: se alguém pagar, o dinheiro entra mas nada é entregue.</small>`);
}
