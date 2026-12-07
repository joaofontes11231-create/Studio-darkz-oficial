/* Vértice Store — multi-loja, cupons por produto, financeiro, DMs, vitrine builder (carrega após o script principal) */
let STORES=[],SID=+localStorage.sid||1,TAB='dash',SC=[],V=null,FIN=null,ORD=[];
const EVN={cart:'Pagamento gerado',approved:'Aprovado',delivered:'Entrega',support:'Suporte/Ticket'};
const DMD={cart:{on:1,owner:1},approved:{on:1,buyer:1,owner:1},delivered:{on:1,buyer:1},support:{on:1,owner:1,staff:1}};
api=async function(p,m='GET',b){const r=await fetch('/api'+p,{method:m,headers:{'Content-Type':'application/json',Authorization:'Bearer '+T,'X-Store':SID},body:b?JSON.stringify(b):undefined});
 if(r.status==401){logout();throw new Error('auth')}const j=await r.json().catch(()=>({error:'Resposta inválida do servidor'}));if(!r.ok)throw new Error(j.error||'Erro');return j};
const cur=()=>STORES.find(s=>s.id==SID)||STORES[0]||{name:'Vértice Store',dm:{}};
$('nav').innerHTML=[['dash','📊 Financeiro'],['prod','📦 Produtos'],['cat','🗂️ Categorias'],['cup','🎟️ Cupons'],['ord','🧾 Pedidos'],['cli','👥 Clientes'],['vit','🪟 Vitrines'],['cfg','⚙️ Loja & DMs']].map(([a,b])=>`<button data-t="${a}">${b}</button>`).join('')+'<button onclick="logout()" style="margin-left:auto">Sair</button>';
async function loadStores(){STORES=await api('/stores');if(!STORES.some(s=>s.id==SID))SID=STORES[0].id;bar()}
function bar(){let b=$('#sb');if(!b){$('#app').insertAdjacentHTML('afterbegin','<div id=sb></div>');b=$('#sb')}
 b.innerHTML=`<b class=brand>◆ ${esc(cur().name)}</b><select id=sw onchange="swStore(this.value)">${STORES.map(s=>`<option value=${s.id} ${s.id==SID?'selected':''}>${esc(s.name)}${s.status!='active'?' (suspensa)':''}</option>`).join('')}</select><button class="b" onclick="newStore()">+ Nova loja</button>`;
 document.documentElement.style.setProperty('--ac',cur().color||'#D4AF37')}
function swStore(v){SID=+v;localStorage.sid=v;V=null;bar();go(TAB)}
const go0=go;
go=async function(t){TAB=t;document.querySelectorAll('nav button[data-t]').forEach(b=>b.classList.toggle('on',b.dataset.t==t));if(!STORES.length)await loadStores();
 return({dash,cup,ord,vit,cfg}[t]||go0)(t)};
// ---- DMs / loja ----
const dmMx=dm=>`<table class=dmgrid><tr><th>Evento</th><th>Ativa</th><th>Comprador</th><th>Dono</th><th>Staff</th><th>Cargo (ID — aviso no canal de suporte)</th></tr>${Object.entries(EVN).map(([k,n])=>{const c=dm?.[k]||{};return`<tr data-ev=${k}><td>${n}</td>${['on','buyer','owner','staff'].map(f=>`<td><input type=checkbox data-f=${f} ${c[f]?'checked':''} style="width:auto"></td>`).join('')}<td><input data-f=role value="${esc(c.role||'')}"></td></tr>`}).join('')}</table>`;
const rdDm=root=>{const o={};root.querySelectorAll('tr[data-ev]').forEach(tr=>{const c={};tr.querySelectorAll('[data-f]').forEach(i=>c[i.dataset.f]=i.type=='checkbox'?i.checked:i.value.trim());o[tr.dataset.ev]=c});return o};
const storeForm=s=>`<div class=f><div><label>Nome</label><input name=n value="${esc(s.name||'')}"></div><div><label>guild_id (ID do servidor)</label><input name=g value="${esc(s.guild_id||'')}"></div>
<div><label>Cor</label><input name=c type=color value="${s.color||'#D4AF37'}"></div><div><label>Taxa Mercado Pago (%)</label><input name=fee type=number step=0.01 value="${s.fee_percent??0.99}"></div></div>
<div class=f><div><label>Rodapé padrão</label><input name=f value="${esc(s.footer||'')}"></div><div><label>Canal de suporte/avisos (ID)</label><input name=sc value="${esc(s.support_channel||'')}"></div><div><label>IDs da staff (vírgula)</label><input name=st value="${esc(s.staff_ids||'')}"></div></div>
<div class=f><div><label>Status</label><select name=s><option value=active ${s.status!='suspended'?'selected':''}>Ativa</option><option value=suspended ${s.status=='suspended'?'selected':''}>Suspensa</option></select></div>
<div><label>Licença válida até</label><input name=l type=date value="${s.license_until?new Date(s.license_until).toISOString().slice(0,10):''}"></div>
<div><label>Token Mercado Pago ${s.mp_set?'(configurado — vazio mantém)':''}</label><input name=t type=password autocomplete=off placeholder="APP_USR-..."></div></div>`;
const rdStore=r=>{const g=n=>r.querySelector(`[name=${n}]`).value;return{name:g('n'),guild_id:g('g'),color:g('c'),fee_percent:g('fee'),footer:g('f'),support_channel:g('sc'),staff_ids:g('st'),status:g('s'),license_until:g('l'),mp_token:g('t')}};
function newStore(){let d=$('#sdlg');if(!d){document.body.insertAdjacentHTML('beforeend','<dialog id=sdlg></dialog>');d=$('#sdlg')}
 d.innerHTML=`<h2>Nova loja</h2><div id=sf>${storeForm({})}<h3>Regras de DM</h3>${dmMx(Object.fromEntries(Object.entries(DMD).map(([k,v])=>[k,v])))}</div><div class=row style="margin-top:12px"><button class=b onclick="mkStore()">Criar e usar agora</button><button class="b s" onclick="$('#sdlg').close()">Fechar</button></div>`;d.showModal()}
async function mkStore(){const r=$('#sf'),x=await api('/stores','POST',{...rdStore(r),dm:rdDm(r)});STORES=await api('/stores');SID=x.id;localStorage.sid=SID;V=null;$('#sdlg').close();bar();go('vit')}
async function cfg(){const s=cur();$('#m').innerHTML=`<div class=card id=cf><h2>Loja: ${esc(s.name)}</h2>${storeForm(s)}<label><input type=checkbox id=mpc style="width:auto"> Remover token do Mercado Pago</label>
<h3>Quem recebe DM, em qual evento</h3>${dmMx(s.dm)}<p class=mt>Comprador com DM fechada → o bot abre um canal privado (precisa da permissão "Gerenciar Canais"). Cargo: aviso no canal de suporte. Por produto: edite o produto.</p>
<button class=b onclick="svStore()">Salvar loja</button></div>
<div class=card style="margin-top:14px"><h2>Disparo manual de DM</h2><div class=f><select id=dt><option value=owner>Dono</option><option value=staff>Staff</option><option value=role>Cargo (canal de suporte)</option><option value=buyer>Comprador do pedido #</option><option value=user>ID de usuário</option></select><input id=dx placeholder="Nº do pedido ou ID do usuário"></div>
<textarea id=dm rows=3 placeholder="Mensagem"></textarea><br><br><button class=b onclick="sendDm()">Enviar</button><pre id=dr class=mt></pre></div>`}
async function svStore(){const r=$('#cf');await api('/stores/'+SID,'PUT',{...rdStore(r),dm:rdDm(r),mp_clear:$('#mpc').checked});await loadStores();alert('Loja salva');cfg()}
async function sendDm(){const t=$('#dt').value,x=$('#dx').value.trim(),r=await api('/dm/send','POST',{target:t,orderId:x,userId:x,text:$('#dm').value});$('#dr').textContent=JSON.stringify(r.result)}
// ---- financeiro ----
async function dash(){const f=FIN||(FIN={from:new Date(Date.now()-29*864e5).toISOString().slice(0,10),to:new Date().toISOString().slice(0,10),status:'',all:false});
 const d=await api(`/finance?from=${f.from}&to=${f.to}&status=${f.status}&all=${f.all?1:0}`),mx=Math.max(1,...d.series.map(x=>x.bruto));
 $('#m').innerHTML=`<div class="card row"><input type=date id=ff value=${f.from} style="width:auto"><input type=date id=ft value=${f.to} style="width:auto"><select id=fs style="width:auto"><option value="">Todos status</option>${['paid','pending','cancelled'].map(x=>`<option ${f.status==x?'selected':''}>${x}</option>`).join('')}</select>
 <label style="margin:0"><input type=checkbox id=fa ${f.all?'checked':''} style="width:auto"> Todas as lojas</label><button class=b onclick="finGo()">Filtrar</button></div><br>
 <div class=grid><div class=card><span>Faturamento bruto</span><b>${brl(d.bruto)}</b></div><div class=card><span>Lucro líquido</span><b>${brl(d.liquido)}</b></div><div class=card><span>Taxas</span><b>${brl(d.taxas)}</b></div>
 <div class=card><span>Custos</span><b>${brl(d.custos)}</b></div><div class=card><span>Vendas</span><b>${d.vendas}</b></div><div class=card><span>Ticket médio</span><b>${brl(d.ticket)}</b></div><div class=card><span>Pendentes</span><b>${d.pendentes}</b></div></div>
 <div class=card><span>Vendas por dia (bruto)</span><div class=bars>${d.series.map(x=>`<div class=bar title="${x.d}: ${x.vendas} venda(s) • ${brl(x.bruto)}"><i style="height:${x.bruto/mx*100}%"></i><small>${x.d.slice(5)}</small></div>`).join('')||'<span class=mt>Sem vendas no período</span>'}</div></div><br>
 <div class="card scroll"><table><tr><th>#</th>${f.all?'<th>Loja</th>':''}<th>Cliente</th><th>Valor</th><th>Líquido</th><th>Status</th><th>Data</th></tr>${d.history.map(x=>`<tr><td>${x.id}</td>${f.all?`<td>${esc(x.store)}</td>`:''}<td>${esc(x.username)}</td><td>${brl(x.amount)}</td><td>${brl(x.liquido)}</td><td><span class="tag ${x.status}">${x.status}</span></td><td>${dt(x.created_at)}</td></tr>`).join('')}</table></div>
 <p class=mt>Líquido = bruto − taxa da loja (%) − custo dos produtos.</p>`}
function finGo(){FIN={from:$('#ff').value,to:$('#ft').value,status:$('#fs').value,all:$('#fa').checked};dash()}
// ---- produto: custo e DMs ----
const edit0=edit;
edit=function(id){edit0(id);const x=id?PRODS.find(p=>p.id==id):{cost:0,dm_json:''};let dm={};try{dm=JSON.parse(x.dm_json||'{}')}catch{}$('#e_ds').rows=8;
 $('#e_ac').closest('label').insertAdjacentHTML('beforebegin',`<label>Custo (R$) — para o lucro líquido</label><input id=e_co type=number step=0.01 min=0 value="${x.cost||0}"><label>DMs ao comprador deste produto</label><div class=row>${['cart','approved','delivered'].map(k=>`<label><input type=checkbox class=dmk data-k=${k} ${dm[k]===false?'':'checked'} style="width:auto"> ${EVN[k]}</label>`).join('')}</div>`)};
save=async function(id){const dm={};document.querySelectorAll('.dmk').forEach(c=>{if(!c.checked)dm[c.dataset.k]=false});
 const b={name:$('#e_n').value,price:$('#e_pr').value,stock:$('#e_st').value,category_id:$('#e_cat').value,image:$('#e_im').value,description:$('#e_ds').value,content:$('#e_ct').value,demo:$('#e_dm').value,active:$('#e_ac').checked?1:0,cost:$('#e_co').value,dm};
 const r=id?await api('/products/'+id,'PUT',b):await api('/products','POST',b);await go('prod');id?$('#dlg').close():edit(r.id)};
// ---- cupons ----
async function cup(){const[c,p]=await Promise.all([api('/coupons'),api('/products')]);PRODS=p;
 $('#m').innerHTML=`<h2>Novo cupom</h2><div class=f><input id=cc placeholder="CÓDIGO"><input id=cp type=number min=1 max=100 placeholder="% desconto"><input id=cu type=number min=1 placeholder="Usos totais (vazio = ∞)"></div>
 <label>Vale para (Ctrl/Cmd para vários — nenhum selecionado = todos os produtos)</label><select id=cpr multiple class=sel>${p.map(x=>`<option value=${x.id}>#${x.id} ${esc(x.name)}</option>`).join('')}</select>
 <label><input type=checkbox id=co1 checked style="width:auto"> Uso único por usuário</label><button class=b onclick="addC2()">Criar</button><br><br>
 <div class="card scroll"><table><tr><th>Código</th><th>Desconto</th><th>Usos</th><th>Aplica-se a</th><th>Por usuário</th><th></th></tr>${c.map(x=>`<tr><td>${esc(x.code)}</td><td>${x.percent}%</td><td>${x.uses_left<0?'∞':x.uses_left}</td>
 <td>${x.product_ids.length?x.product_ids.map(i=>'#'+i).join(', '):'Todos'}</td><td>${x.once_per_user?'1 uso':'ilimitado'}</td><td><button class="b d" onclick="delC2(${x.id})">X</button></td></tr>`).join('')}</table></div>
 <p class=mt>Regra: 1 cupom por pedido; no carrinho o cliente pode adicionar ou remover.</p>`}
async function addC2(){await api('/coupons','POST',{code:$('#cc').value,percent:$('#cp').value,uses:$('#cu').value,product_ids:[...$('#cpr').selectedOptions].map(o=>+o.value),once_per_user:$('#co1').checked});cup()}
function delC2(id){confirm('Remover cupom?')&&api('/coupons/'+id,'DELETE').then(cup)}
// ---- pedidos ----
async function ord(){ORD=await api('/orders');$('#m').innerHTML=`<div class="card scroll"><table><tr><th>#</th><th>Cliente</th><th>Itens</th><th>Valor</th><th>Cupom</th><th>Status</th><th>Entrega</th><th>Data</th><th></th></tr>
 ${ORD.map(x=>`<tr><td>${x.id}</td><td>${esc(x.username)}<br><small class=mt>${x.user_id}</small></td><td>${esc(x.items)}</td><td>${brl(x.amount)}</td><td>${esc(x.coupon||'-')}</td><td><span class="tag ${x.status}">${x.status}</span></td><td>${x.delivered?'✅':'—'}</td><td>${dt(x.created_at)}</td>
 <td class=row>${x.status=='paid'?`<button class="b s" onclick="rs(${x.id})">Reenviar</button>`:x.status=='pending'?`${x.pix_code?`<button class="b s" onclick="cpx(${x.id})">📋 Pix</button>`:''}<button class="b g" onclick="ap(${x.id})">Aprovar</button><button class="b d" onclick="cn(${x.id})">Cancelar</button>`:''}<button class="b s" onclick="dmb(${x.id})">✉️</button></td></tr>`).join('')}</table></div>`}
function cpx(id){navigator.clipboard.writeText(ORD.find(x=>x.id==id).pix_code).then(()=>alert('Pix copiado!'),()=>prompt('Copie o Pix:',ORD.find(x=>x.id==id).pix_code))}
async function dmb(id){const t=prompt('Mensagem de DM ao comprador do pedido #'+id);if(!t)return;const r=await api('/dm/send','POST',{target:'buyer',orderId:id,text:t});alert('Resultado: '+JSON.stringify(r.result))}
// ---- vitrine builder ----
const dmSum=dm=>Object.entries(EVN).map(([k,n])=>{const c=dm?.[k];if(!c?.on)return`<div>🔕 ${n}: desligada</div>`;const t=[c.buyer?'comprador':'',c.owner?'dono':'',c.staff?'staff':'',c.role?'cargo':''].filter(Boolean);return`<div>📩 ${n}: ${t.join(', ')||'ninguém'}</div>`}).join('');
async function vit(){[PRODS,SC]=await Promise.all([api('/products'),api('/showcases')]);
 if(!V||V.store!=SID)V={store:SID,id:0,title:cur().name,description:'',color:cur().color||'#D4AF37',image:'',thumb:'',footer:cur().footer||'',product_ids:[]};
 $('#m').innerHTML=`<div class=row style="margin-bottom:12px"><select id=vs onchange="vload(this.value)" style="width:auto"><option value=0>+ Nova vitrine</option>${SC.map(s=>`<option value=${s.id} ${s.id==V.id?'selected':''}>#${s.id} ${esc(s.title||'sem título')}</option>`).join('')}</select><button class="b d" onclick="vdel()">Excluir</button></div>
 <div class=two><div class=card><label>Título</label><input id=v_t value="${esc(V.title)}" oninput=vprev()><label>Descrição (quebras de linha ok, até 4000)</label><textarea id=v_d rows=7 oninput=vprev()>${esc(V.description)}</textarea>
 <div class=f><div><label>Cor</label><input id=v_c type=color value="${V.color||'#D4AF37'}" oninput=vprev()></div><div><label>Rodapé</label><input id=v_f value="${esc(V.footer)}" oninput=vprev()></div></div>
 <label>Imagem grande (URL ou upload)</label><div class=row><input id=v_i style="flex:1" value="${esc(V.image)}" oninput=vprev()><input type=file accept="image/*" style="width:auto" onchange="vup(this,'v_i')"></div>
 <label>Miniatura (URL ou upload)</label><div class=row><input id=v_th style="flex:1" value="${esc(V.thumb)}" oninput=vprev()><input type=file accept="image/*" style="width:auto" onchange="vup(this,'v_th')"></div>
 <label>Produtos (até 25)</label><div class=keys style="max-height:160px">${PRODS.filter(p=>p.active).map(p=>`<label style="display:flex;gap:6px;margin:2px 0"><input type=checkbox class=vpk value=${p.id} ${V.product_ids.includes(p.id)?'checked':''} style="width:auto" onchange=vprev()> #${p.id} ${esc(p.name)} — ${brl(p.price)}</label>`).join('')}</div>
 <hr style="border-color:var(--bd)"><label>Canal do servidor</label><div class=row><select id=v_ch style="flex:1"></select><button class="b s" onclick="loadCh()">↻</button></div>
 <div class=row style="margin-top:8px"><button class=b onclick="vpub()">🚀 Publicar Vitrine</button><button class="b s" onclick="vsave().then(()=>alert('Salva!'))">💾 Salvar</button></div>
 <label>Enviar teste (sem cobrança): vitrine, cupom, Pix e DMs</label><div class=row><select id=v_m style="width:auto"><option value=dm>DM</option><option value=channel>Canal privado</option></select><input id=v_u placeholder="Seu ID de usuário Discord" style="flex:1"><button class="b g" onclick="vtest()">🧪 Enviar Teste</button></div><div id=vrep></div></div>
 <div><label>Pré-visualização (Discord)</label><div id=vp></div></div></div>`;vprev();loadCh()}
const vget=()=>({id:V.id,store:SID,title:$('#v_t').value,description:$('#v_d').value,color:$('#v_c').value,image:$('#v_i').value.trim(),thumb:$('#v_th').value.trim(),footer:$('#v_f').value,product_ids:[...document.querySelectorAll('.vpk:checked')].map(c=>+c.value)});
function vprev(){V=vget();const ps=V.product_ids.map(i=>PRODS.find(p=>p.id==i)).filter(Boolean),im=u=>u?(u.startsWith('/')?u:u):'';
 $('#vp').innerHTML=`<div class=emb style="border-left-color:${V.color||'#D4AF37'}">${V.thumb?`<img src="${esc(im(V.thumb))}" style="width:64px;float:right">`:''}<b>${esc(V.title||cur().name)}</b><p>${esc(V.description||'')}</p>${V.image?`<img src="${esc(im(V.image))}">`:''}<small class=mt>${esc(V.footer||cur().footer||'')}</small></div>
 <div class=emb style="margin-top:8px;border-left-color:#2a2f3a"><div class=btn style="display:block;padding:8px">▾ Selecione um produto</div>${ps.map(p=>`<div class=mt>• ${esc(p.name)} — ${brl(p.price)} ${p.avail==0?'(esgotado)':p.avail>0?'('+p.avail+' em estoque)':''}</div>`).join('')||'<span class=mt>Nenhum produto selecionado</span>'}<div><span class=btn>🧾 Carrinho</span></div></div>
 <div class=card style="margin-top:8px;font-size:12px"><b>DMs ligadas nesta loja</b>${dmSum(cur().dm)}</div>`}
async function vsave(){const b=vget(),r=V.id?await api('/showcases/'+V.id,'PUT',b):await api('/showcases','POST',b);V.id=r.id||V.id;SC=await api('/showcases');return V.id}
function vload(id){const s=SC.find(x=>x.id==id);V=s?{...s,store:SID}:null;vit()}
async function vdel(){if(V?.id&&confirm('Excluir vitrine?')){await api('/showcases/'+V.id,'DELETE');V=null;vit()}}
async function vup(i,t){const f=i.files[0];if(!f)return;const du=await new Promise(r=>{const fr=new FileReader();fr.onload=()=>r(fr.result);fr.readAsDataURL(f)});$('#'+t).value=(await api('/upload','POST',{data:du})).url;vprev()}
async function loadCh(){try{const c=await api('/channels');$('#v_ch').innerHTML=c.map(x=>`<option value=${x.id}>#${esc(x.name)}</option>`).join('')}catch(e){$('#v_ch').innerHTML=`<option value="">${esc(e.message)}</option>`}}
async function vpub(){const ch=$('#v_ch').value;if(!ch)return alert('Selecione um canal');const id=await vsave(),r=await api(`/showcases/${id}/publish`,'POST',{channelId:ch});alert('Vitrine '+r.result+'!')}
async function vtest(){const id=await vsave();$('#vrep').innerHTML='Testando…';const r=await api(`/showcases/${id}/test`,'POST',{mode:$('#v_m').value,userId:$('#v_u').value.trim()});
 $('#vrep').innerHTML=r.steps.map(s=>`<div class="${s.ok?'ok':'er'}">${s.ok?'✅':'❌'} ${esc(s.step)} — ${esc(s.detail)}</div>`).join('')}
if(T)loadStores().catch(()=>{});