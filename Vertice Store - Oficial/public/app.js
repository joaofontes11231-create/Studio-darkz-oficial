/* Vértice Store — painel corporativo (sidebar + abas). Único script da página. */
'use strict';
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
const brl=n=>'R$ '+Number(n||0).toFixed(2).replace('.',','),
esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),
dt=t=>t?new Date(t).toLocaleString('pt-BR'):'-',
ls={get(k){try{return localStorage.getItem(k)}catch{return null}},set(k,v){try{localStorage.setItem(k,v)}catch{}},del(k){try{localStorage.removeItem(k)}catch{}}};
let T=ls.get('t')||'',ROLE=ls.get('role')||'',SID=+ls.get('sid')||1,TAB=ls.get('tab')||'dash',SUB={prod:'list',ord:'all'},
STORES=[],CATS=[],PRODS=[],SC=[],V=null,FIN=null,ORD=[],CH={g:'',channels:[],categories:[],err:''};
const EVN={cart:'Pagamento gerado',approved:'Aprovado',delivered:'Entrega',support:'Suporte/Ticket'};
const DMD={cart:{on:1,owner:1},approved:{on:1,buyer:1,owner:1},delivered:{on:1,buyer:1},support:{on:1,owner:1,staff:1}};
const NAV=[['dash','📊','Visão Geral'],['prod','📦','Produtos & Vitrine'],['cup','🎟️','Cupons'],['ord','🧾','Pedidos & Carrinhos'],['cfg','⚙️','Configurações da Loja'],['adm','👑','Admin Master / Lojas']];
const isAdmin=()=>ROLE==='admin',cur=()=>STORES.find(s=>s.id==SID)||STORES[0]||{name:'Vértice Store',dm:{}};

/* ---------- feedback ---------- */
function toast(msg,type='ok'){const t=document.createElement('div');t.className='toast '+type;t.innerHTML=`<span>${type=='ok'?'✓':'✕'}</span><div>${esc(msg)}</div>`;$('#toasts').append(t);
 setTimeout(()=>{t.classList.add('out');setTimeout(()=>t.remove(),320)},type=='ok'?2800:5200)}
async function busy(btn,fn){if(btn){if(btn.disabled)return;btn.disabled=true;btn.classList.add('load')}
 try{return await fn()}catch(e){if(e.message!=='auth')toast(e.message||'Erro','er')}finally{if(btn&&btn.isConnected){btn.disabled=false;btn.classList.remove('load')}}}
addEventListener('unhandledrejection',e=>{if(e.reason?.message!=='auth')toast(e.reason?.message||'Erro inesperado','er')});
const flash=sel=>{const r=$(sel);if(r){r.classList.add('flash');r.scrollIntoView({block:'nearest'})}};
const ask=(title,body,okTxt='Confirmar',danger)=>new Promise(res=>{const d=$('#dlg');d.className='sm';d.innerHTML=`<h2>${esc(title)}</h2><p class=mt>${esc(body)}</p><div class=foot><button class="b s" data-v=0>Cancelar</button><button class="b ${danger?'d':''}" data-v=1>${esc(okTxt)}</button></div>`;
 d.onclick=e=>{const v=e.target.dataset?.v;if(v!=null){d.onclick=null;d.close();res(v==1)}};d.oncancel=()=>res(false);d.showModal()});

/* ---------- API ---------- */
async function api(p,m='GET',b){const r=await fetch('/api'+p,{method:m,headers:{'Content-Type':'application/json',Authorization:'Bearer '+T,'X-Store':SID},body:b?JSON.stringify(b):undefined});
 if(r.status==401){logout(true);throw new Error('auth')}const j=await r.json().catch(()=>({error:'Resposta inválida do servidor'}));if(!r.ok)throw new Error(j.error||'Erro');return j}

/* ---------- login / sessão ---------- */
async function doLogin(f){const fd=new FormData(f),b={password:fd.get('password')},g=String(fd.get('guild_id')||'').trim();if(g)b.guild_id=g;
 const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}),j=await r.json().catch(()=>({}));
 if(!r.ok){$('#lerr').textContent=j.error||'Senha incorreta';return}
 T=j.token;ROLE=j.role||(g?'store':'admin');ls.set('t',T);ls.set('role',ROLE);if(j.store?.id){SID=j.store.id;ls.set('sid',SID)}$('#lerr').textContent='';init()}
function logout(soft){['t','role'].forEach(ls.del);T='';ROLE='';if(soft){showLogin()}else location.reload()}
function showLogin(){$('#app').hidden=true;$('#login').hidden=false;$('#pw')?.focus()}
async function init(){$('#login').hidden=true;$('#app').hidden=false;
 $('#nav').innerHTML=NAV.filter(n=>n[0]!='adm'||isAdmin()).map(([k,i,n])=>`<button data-act=tab data-t=${k}><span>${i}</span>${n}</button>`).join('');
 $('#who').textContent=isAdmin()?'Superadmin':'Dono da loja';
 await loadStores();go(NAV.some(n=>n[0]==TAB)&&(TAB!='adm'||isAdmin())?TAB:'dash')}
async function loadStores(){STORES=await api('/stores');if(!STORES.some(s=>s.id==SID)&&STORES[0])SID=STORES[0].id;ls.set('sid',SID);bar()}
function bar(){const sw=$('#sw');sw.innerHTML=STORES.map(s=>`<option value=${s.id} ${s.id==SID?'selected':''}>${esc(s.name)}${s.status!='active'?' (suspensa)':''}</option>`).join('');
 sw.disabled=!isAdmin();document.documentElement.style.setProperty('--ac',cur().color||'#D4AF37')}

/* ---------- navegação ---------- */
async function go(t){if(t=='adm'&&!isAdmin())t='dash';TAB=t;ls.set('tab',t);$$('#nav button').forEach(b=>b.classList.toggle('on',b.dataset.t==t));
 const title=NAV.find(n=>n[0]==t)[2];$('#top').innerHTML=`<h1>${title}</h1><span class=chip>${esc(cur().name)}</span>`;
 $('#m').innerHTML='<div class=skel></div>';
 try{await({dash,prod,cup,ord,cfg,adm}[t])();await loadCh(false)}catch(e){if(e.message!=='auth')$('#m').innerHTML=`<div class="card empty er">${esc(e.message)}</div>`}}
const pills=(items,sel,act)=>`<div class=pills>${items.map(([k,n])=>`<button data-act=${act} data-k=${k} class="${k==sel?'on':''}">${n}</button>`).join('')}</div>`;

/* ---------- canais & categorias (selects alimentados pela API do Discord) ---------- */
const chSel=(kind,id,val,name)=>`<div class=selrow><select id=${id} ${name?`name=${name}`:''} data-ch=${kind} data-val="${esc(val||'')}"></select><button type=button class="b s ic" data-act=chref title="Atualizar lista de canais">↻</button></div><small class="mt sel-note"></small>`;
async function loadCh(force,g){g=String(g??cur().guild_id??'').trim();
 if(!g){CH={g:'',channels:[],categories:[],err:'Defina o guild_id da loja em Configurações.'}}
 else if(force||CH.g!==g||CH.err){try{const r=await api('/discord/'+g+'/channels');CH={g,channels:r.channels||[],categories:r.categories||[],err:''}}catch(e){if(e.message==='auth')throw e;CH={g,channels:[],categories:[],err:e.message}}}
 fillCh();return CH}
function fillCh(root=document){const cat=Object.fromEntries(CH.categories.map(c=>[c.id,c.name]));
 $$('select[data-ch]',root).forEach(s=>{const v=s.value||s.dataset.val||'',text=s.dataset.ch=='text',note=s.parentElement.nextElementSibling;let h='';
  if(text){h='<option value="">— selecione o canal —</option>';const grp={};CH.channels.forEach(c=>(grp[c.parentId||'']??=[]).push(c));
   Object.entries(grp).sort((a,b)=>(a[0]in cat?0:1)-(b[0]in cat?0:1)||(cat[a[0]]||'').localeCompare(cat[b[0]]||'')).forEach(([p,l])=>h+=`<optgroup label="${esc(cat[p]||'Sem categoria')}">${l.map(c=>`<option value=${c.id}>#${esc(c.name)}</option>`).join('')}</optgroup>`)}
  else h='<option value="">— sem categoria —</option>'+CH.categories.map(c=>`<option value=${c.id}>📁 ${esc(c.name)}</option>`).join('');
  const known=(text?CH.channels:CH.categories).some(c=>c.id==v);if(v&&!known)h+=`<option value=${esc(v)}>ID atual: ${esc(v)}</option>`;
  s.innerHTML=h;s.value=v;s.dataset.val='';if(note)note.textContent=CH.err?'⚠ '+CH.err:`${text?CH.channels.length+' canais':CH.categories.length+' categorias'} carregado(s)`;if(note)note.classList.toggle('er',!!CH.err)})}
function guildFor(el){const f=el.closest('[data-g]');return f?$('[name=g]',f)?.value.trim():cur().guild_id}

/* ---------- Visão Geral ---------- */
async function dash(){const f=FIN||(FIN={from:new Date(Date.now()-29*864e5).toISOString().slice(0,10),to:new Date().toISOString().slice(0,10),status:'',all:false});
 const d=await api(`/finance?from=${f.from}&to=${f.to}&status=${f.status}&all=${f.all&&isAdmin()?1:0}`),mx=Math.max(1,...d.series.map(x=>x.bruto));
 $('#m').innerHTML=`<div class="card row"><input type=date id=ff value=${f.from} style="width:auto"><input type=date id=ft value=${f.to} style="width:auto"><select id=fs style="width:auto"><option value="">Todos status</option>${['paid','pending','cancelled'].map(x=>`<option ${f.status==x?'selected':''}>${x}</option>`).join('')}</select>
 ${isAdmin()?`<label class=chk style="margin:0"><input type=checkbox id=fa ${f.all?'checked':''}> Todas as lojas</label>`:''}<button class=b data-act=fin>Filtrar</button></div>
 <div class=grid><div class=kpi><small>Faturamento bruto</small><b>${brl(d.bruto)}</b></div><div class=kpi><small>Lucro líquido</small><b>${brl(d.liquido)}</b></div><div class=kpi><small>Taxas</small><b>${brl(d.taxas)}</b></div><div class=kpi><small>Custos</small><b>${brl(d.custos)}</b></div><div class=kpi><small>Vendas</small><b>${d.vendas}</b></div><div class=kpi><small>Ticket médio</small><b>${brl(d.ticket)}</b></div><div class=kpi><small>Pendentes</small><b>${d.pendentes}</b></div></div>
 <div class=card><h2>Vendas por dia (bruto)</h2><div class=bars>${d.series.map(x=>`<div class=bar title="${x.d}: ${x.vendas} venda(s) • ${brl(x.bruto)}"><i style="height:${x.bruto/mx*100}%"></i><small>${x.d.slice(5)}</small></div>`).join('')||'<span class=mt>Sem vendas no período</span>'}</div></div>
 <div class="card tw"><table><thead><tr><th>#</th>${f.all?'<th>Loja</th>':''}<th>Cliente</th><th>Valor</th><th>Líquido</th><th>Status</th><th>Data</th></tr></thead><tbody>${d.history.map(x=>`<tr><td>${x.id}</td>${f.all?`<td>${esc(x.store)}</td>`:''}<td>${esc(x.username)}</td><td>${brl(x.amount)}</td><td>${brl(x.liquido)}</td><td><span class="pill ${stc(x.status)}">${x.status}</span></td><td>${dt(x.created_at)}</td></tr>`).join('')||'<tr><td colspan=7 class=empty>Nenhuma venda no período</td></tr>'}</tbody></table></div>
 <p class=mt><small>Líquido = bruto − taxa da loja (%) − custo dos produtos.</small></p>`}
const stc=s=>s=='paid'?'ok':s=='pending'?'wa':'er';

/* ---------- Produtos & Vitrine ---------- */
async function prod(){[CATS,PRODS]=await Promise.all([api('/categories'),api('/products')]);
 $('#m').innerHTML=pills([['list','Produtos'],['cats','Categorias'],['vit','Vitrines']],SUB.prod,'sub')+'<div id=sub></div>';await sub()}
async function sub(){const s=SUB.prod,m=$('#sub');
 if(s=='list'){const lastCh=ls.get('pch_'+SID)||'';
  m.innerHTML=`<div class="row" style="margin-bottom:14px"><button class=b data-act=pedit data-id=0>+ Novo produto</button><button class="b s" data-act=seed>🧪 Produto demonstração</button><span class="mt" style="margin-left:auto"><small>Escolha o canal em cada linha e clique em “Enviar no Discord”.</small></span></div>
  <div class="card tw"><table><thead><tr><th></th><th>Produto</th><th>Categoria</th><th>Preço</th><th>Estoque</th><th>Status</th><th style="min-width:300px">Enviar no Discord</th><th></th></tr></thead><tbody>
  ${PRODS.map(x=>`<tr id=p${x.id}><td>${x.image?`<img class=th src="${esc(x.image)}" alt="">`:''}</td><td><b>#${x.id}</b> ${esc(x.name)}</td><td>${esc(x.cat||'-')}</td><td>${brl(x.price)}</td>
  <td>${x.avail<0?'∞':x.avail}${x.keys?`<br><small class=mt>🔑 ${x.keys_free}/${x.keys}</small>`:''}</td><td><span class="pill ${x.active?'ok':''}">${x.active?'Ativo':'Inativo'}</span></td>
  <td><div class=selrow>${`<select data-ch=text data-pch=${x.id} data-val="${esc(lastCh)}" aria-label="Canal"></select>`}<button class=b data-act=ppost data-id=${x.id}>📤 Enviar no Discord</button></div></td>
  <td><div class=acts><button class="b s sm" data-act=pedit data-id=${x.id}>Editar</button><button class="b d sm" data-act=pdel data-id=${x.id}>Remover</button></div></td></tr>`).join('')||'<tr><td colspan=8 class=empty>Nenhum produto ainda.</td></tr>'}</tbody></table></div>
  <div class=row style="margin-top:8px"><button class="b s sm" data-act=chref>↻ Atualizar lista de canais</button><small class="mt sel-note" id=gnote></small></div>`}
 if(s=='cats'){m.innerHTML=`<div class=card><h2>Nova categoria</h2><div class=f><input id=cn placeholder="Nome"><input id=ce placeholder="Emoji (ex: 🎮)"></div><button class=b data-act=cadd>Criar categoria</button></div>
  <div class="card tw"><table><thead><tr><th>ID</th><th>Categoria</th><th>Produtos</th><th style="min-width:280px">Postar painel no canal</th><th></th></tr></thead><tbody>${CATS.map(c=>`<tr id=c${c.id}><td>${c.id}</td><td>${esc(c.emoji)} ${esc(c.name)}</td><td>${c.n}</td>
  <td><div class=selrow><select data-ch=text data-pch=cat${c.id} data-val="${esc(ls.get('pch_'+SID)||'')}"></select><button class="b sm" data-act=cpost data-id=${c.id}>📤 Postar</button></div></td>
  <td><div class=acts><button class="b s sm" data-act=cren data-id=${c.id}>Renomear</button><button class="b d sm" data-act=cdel data-id=${c.id}>Remover</button></div></td></tr>`).join('')||'<tr><td colspan=5 class=empty>Sem categorias.</td></tr>'}</tbody></table></div>`}
 if(s=='vit')await vit();
 fillCh(m);if(s!='vit'){const n=$('#gnote');if(n)n.textContent=CH.err?'⚠ '+CH.err:`${CH.channels.length} canais carregados`}}
async function seed(el){await busy(el,async()=>{await api('/demo-seed','POST');toast('Produto de demonstração criado');await prod()})}
async function pdel(el){const id=el.dataset.id;if(!await ask('Remover produto?','Esta ação não pode ser desfeita.','Remover',1))return;
 await busy(el,async()=>{await api('/products/'+id,'DELETE');const r=$('#p'+id);r?.classList.add('gone');toast('Produto removido');setTimeout(prod,300)})}
async function ppost(el){const id=el.dataset.id,sel=$(`[data-pch="${id}"]`),ch=sel.value;if(!ch)return toast('Selecione um canal para enviar','er');
 ls.set('pch_'+SID,ch);await busy(el,async()=>{await api(`/products/${id}/post`,'POST',{channelId:ch});toast('Produto enviado em #'+(sel.selectedOptions[0]?.textContent.replace(/^#/,'')||ch));flash('#p'+id)})}
async function cpost(el){const id=el.dataset.id,sel=$(`[data-pch="cat${id}"]`),ch=sel.value;if(!ch)return toast('Selecione um canal','er');ls.set('pch_'+SID,ch);
 await busy(el,async()=>{await api('/panel/post','POST',{channelId:ch,categoryId:id});toast('Painel da categoria enviado');flash('#c'+id)})}
async function cadd(el){await busy(el,async()=>{await api('/categories','POST',{name:$('#cn').value,emoji:$('#ce').value});toast('Categoria criada');await prod()})}
async function cren(el){const c=CATS.find(x=>x.id==el.dataset.id),d=$('#dlg');d.className='sm';d.innerHTML=`<h2>Renomear categoria</h2><label>Nome</label><input id=rn value="${esc(c.name)}"><label>Emoji</label><input id=re value="${esc(c.emoji)}"><div class=foot><button class="b s" data-act=close>Cancelar</button><button class=b data-act=crensave data-id=${c.id}>Salvar</button></div>`;d.showModal()}
async function crensave(el){await busy(el,async()=>{await api('/categories/'+el.dataset.id,'PUT',{name:$('#rn').value,emoji:$('#re').value});$('#dlg').close();toast('Categoria atualizada');await prod()})}
async function cdel(el){if(!await ask('Remover categoria?','Os produtos ficam sem categoria.','Remover',1))return;await busy(el,async()=>{await api('/categories/'+el.dataset.id,'DELETE');toast('Categoria removida');await prod()})}

/* editor de produto */
const catSel=v=>`<select id=e_cat><option value="">Sem categoria</option>${CATS.map(c=>`<option value=${c.id} ${c.id==v?'selected':''}>${esc(c.emoji)} ${esc(c.name)}</option>`).join('')}</select>`;
function pedit(el){const id=+el.dataset.id,x=id?PRODS.find(p=>p.id==id):{name:'',price:'',stock:-1,description:'',content:'',demo:'',image:'',active:1,category_id:'',cost:0,dm_json:''};let dm={};try{dm=JSON.parse(x.dm_json||'{}')}catch{}
 const d=$('#dlg');d.className='';d.innerHTML=`<h2>${id?'Editar produto #'+id:'Novo produto'}</h2><div class=two data-prev=pprev><div>
 <label>Nome</label><input id=e_n value="${esc(x.name)}">
 <div class=f><div><label>Preço (R$)</label><input id=e_pr type=number step=0.01 value="${x.price}"></div><div><label>Estoque manual (vazio = ∞)</label><input id=e_st type=number value="${x.stock<0?'':x.stock}"></div><div><label>Custo (R$)</label><input id=e_co type=number step=0.01 min=0 value="${x.cost||0}"></div></div>
 <label>Categoria</label>${catSel(x.category_id)}
 <label>Imagem (URL ou upload)</label><div class=row><input id=e_im style="flex:1" value="${esc(x.image)}"><input type=file id=e_f accept="image/*" style="width:auto" data-act=upl data-t=e_im></div>
 <label>Descrição</label><textarea id=e_ds rows=6>${esc(x.description)}</textarea>
 <label>Conteúdo entregue após pagamento</label><textarea id=e_ct rows=2>${esc(x.content)}</textarea>
 <label>Demonstração (botão “Ver demonstração”)</label><textarea id=e_dm rows=2>${esc(x.demo)}</textarea>
 <label>DMs ao comprador deste produto</label><div class=row>${['cart','approved','delivered'].map(k=>`<label class=chk><input type=checkbox class=dmk data-k=${k} ${dm[k]===false?'':'checked'}> ${EVN[k]}</label>`).join('')}</div>
 <label class=chk><input type=checkbox id=e_ac ${x.active?'checked':''}> Produto ativo</label>
 <div class=foot><button class="b s" data-act=close>Fechar</button><button class=b data-act=psave data-id=${id}>Salvar</button></div></div>
 <div><label>Pré-visualização no Discord</label><div id=pv></div>
 ${id?`<label>🔑 Chaves (uma por linha) — viram estoque</label><textarea id=e_k rows=4 placeholder="CHAVE-1&#10;CHAVE-2"></textarea><button class="b g sm" style="margin-top:6px" data-act=kadd data-id=${id}>Adicionar chaves</button><div class="keys card" id=kl style="margin-top:8px"></div>`:'<p class=mt>Salve o produto para adicionar chaves.</p>'}</div></div>`;
 d.showModal();pprev();if(id)loadK(id)}
function pprev(){const v=f=>$('#'+f)?.value??'';$('#pv').innerHTML=`<div class=emb>${v('e_im')?`<img src="${esc(v('e_im'))}" alt="">`:''}<b>${esc(v('e_n')||'Nome')}</b><p>${esc(v('e_ds')||'—')}</p><div>💰 ${brl(v('e_pr'))} &nbsp; 📦 ${v('e_st')===''?'Ilimitado':esc(v('e_st'))}</div><div><span class=btn>🛒 Adicionar ao carrinho</span>${v('e_dm')?'<span class=btn>👁️ Ver demonstração</span>':''}<span class=btn>🧾 Carrinho</span></div></div>`}
async function upload(inp,target){const f=inp.files[0];if(!f)return;const du=await new Promise(r=>{const fr=new FileReader();fr.onload=()=>r(fr.result);fr.readAsDataURL(f)});
 $('#'+target).value=(await api('/upload','POST',{data:du})).url;toast('Imagem enviada');$('#'+target).dispatchEvent(new Event('input',{bubbles:true}))}
async function psave(el){const id=+el.dataset.id,dm={};$$('.dmk').forEach(c=>{if(!c.checked)dm[c.dataset.k]=false});
 const b={name:$('#e_n').value,price:$('#e_pr').value,stock:$('#e_st').value,category_id:$('#e_cat').value,image:$('#e_im').value,description:$('#e_ds').value,content:$('#e_ct').value,demo:$('#e_dm').value,active:$('#e_ac').checked?1:0,cost:$('#e_co').value,dm};
 await busy(el,async()=>{const r=id?await api('/products/'+id,'PUT',b):await api('/products','POST',b);toast(id?'Produto salvo':'Produto criado');SUB.prod='list';await prod();if(id)$('#dlg').close();else{const n=$('#dlg');pedit({dataset:{id:r.id}});}flash('#p'+(r.id||id))})}
async function loadK(id){const k=await api('/products/'+id+'/keys');$('#kl').innerHTML=k.length?k.map(x=>`<div class=row style="justify-content:space-between">${x.order_id?`<s class=mt>${esc(x.chave)}</s> <small>pedido #${x.order_id}</small>`:`<span>${esc(x.chave)}</span><a href=# data-act=kdel data-id=${x.id} data-p=${id}>🗑️</a>`}</div>`).join(''):'<span class=mt>Nenhuma chave</span>'}
async function kadd(el){await busy(el,async()=>{const r=await api(`/products/${el.dataset.id}/keys`,'POST',{keys:$('#e_k').value});$('#e_k').value='';toast(r.added+' chave(s) adicionada(s)');await loadK(el.dataset.id);PRODS=await api('/products')})}
async function kdel(el){await api('/keys/'+el.dataset.id,'DELETE');toast('Chave removida');loadK(el.dataset.p)}

/* vitrines */
const dmSum=dm=>Object.entries(EVN).map(([k,n])=>{const c=dm?.[k];if(!c?.on)return`<div>🔕 ${n}: desligada</div>`;const t=[c.buyer?'comprador':'',c.owner?'dono':'',c.staff?'staff':'',c.role?'cargo':''].filter(Boolean);return`<div>📩 ${n}: ${t.join(', ')||'ninguém'}</div>`}).join('');
async function vit(){SC=await api('/showcases');
 if(!V||V.store!=SID)V={store:SID,id:0,title:cur().name,description:'',color:cur().color||'#D4AF37',image:'',thumb:'',footer:cur().footer||'',product_ids:[]};
 $('#sub').innerHTML=`<div class=row style="margin-bottom:12px"><select id=vs style="width:auto" data-act=vload><option value=0>+ Nova vitrine</option>${SC.map(s=>`<option value=${s.id} ${s.id==V.id?'selected':''}>#${s.id} ${esc(s.title||'sem título')}</option>`).join('')}</select><button class="b d sm" data-act=vdel>Excluir</button></div>
 <div class=two data-prev=vprev><div class=card><label>Título</label><input id=v_t value="${esc(V.title)}"><label>Descrição (até 4000)</label><textarea id=v_d rows=6>${esc(V.description)}</textarea>
 <div class=f><div><label>Cor</label><input id=v_c type=color value="${V.color||'#D4AF37'}"></div><div><label>Rodapé</label><input id=v_f value="${esc(V.footer)}"></div></div>
 <label>Imagem grande</label><div class=row><input id=v_i style="flex:1" value="${esc(V.image)}"><input type=file accept="image/*" style="width:auto" data-act=upl data-t=v_i></div>
 <label>Miniatura</label><div class=row><input id=v_th style="flex:1" value="${esc(V.thumb)}"><input type=file accept="image/*" style="width:auto" data-act=upl data-t=v_th></div>
 <label>Produtos (até 25)</label><div class=pick>${PRODS.filter(p=>p.active).map(p=>`<label class=chk><input type=checkbox class=vpk value=${p.id} ${V.product_ids.includes(p.id)?'checked':''}> #${p.id} ${esc(p.name)} — ${brl(p.price)}</label>`).join('')||'<span class=mt>Sem produtos ativos</span>'}</div>
 <label>Canal do servidor</label>${chSel('text','v_ch',ls.get('pch_'+SID))}
 <div class=row style="margin-top:10px"><button class=b data-act=vpub>🚀 Publicar Vitrine</button><button class="b s" data-act=vsave>💾 Salvar</button></div>
 <label>Enviar teste (sem cobrança): vitrine, cupom, Pix e DMs</label><div class=row><select id=v_m style="width:auto"><option value=dm>DM</option><option value=channel>Canal privado</option></select><input id=v_u placeholder="Seu ID de usuário Discord" style="flex:1"><button class="b g" data-act=vtest>🧪 Enviar Teste</button></div><div id=vrep></div></div>
 <div><label>Pré-visualização (Discord)</label><div id=vp></div></div></div>`;vprev()}
const vget=()=>({id:V.id,store:SID,title:$('#v_t').value,description:$('#v_d').value,color:$('#v_c').value,image:$('#v_i').value.trim(),thumb:$('#v_th').value.trim(),footer:$('#v_f').value,product_ids:$$('.vpk:checked').map(c=>+c.value)});
function vprev(){V=vget();const ps=V.product_ids.map(i=>PRODS.find(p=>p.id==i)).filter(Boolean);
 $('#vp').innerHTML=`<div class=emb style="border-left-color:${V.color||'#D4AF37'}">${V.thumb?`<img src="${esc(V.thumb)}" style="width:64px;float:right" alt="">`:''}<b>${esc(V.title||cur().name)}</b><p>${esc(V.description||'')}</p>${V.image?`<img src="${esc(V.image)}" alt="">`:''}<small class=mt>${esc(V.footer||cur().footer||'')}</small></div>
 <div class=emb style="margin-top:8px;border-left-color:#3a3d44"><div class=btn style="display:block;padding:8px">▾ Selecione um produto</div>${ps.map(p=>`<div class=mt>• ${esc(p.name)} — ${brl(p.price)} ${p.avail==0?'(esgotado)':p.avail>0?'('+p.avail+' em estoque)':''}</div>`).join('')||'<span class=mt>Nenhum produto selecionado</span>'}<div><span class=btn>🧾 Carrinho</span></div></div>
 <div class=card style="margin-top:8px;font-size:12px"><b>DMs ligadas nesta loja</b>${dmSum(cur().dm)}</div>`}
async function vsave(el){const run=async()=>{const b=vget(),r=V.id?await api('/showcases/'+V.id,'PUT',b):await api('/showcases','POST',b);V.id=r.id||V.id;SC=await api('/showcases');return V.id};
 if(!el)return run();return busy(el,async()=>{await run();toast('Vitrine salva')})}
function vload(el){const s=SC.find(x=>x.id==el.value);V=s?{...s,store:SID}:null;vit().then(()=>fillCh($('#sub')))}
async function vdel(el){if(V?.id&&await ask('Excluir vitrine?','A vitrine será removida.','Excluir',1))await busy(el,async()=>{await api('/showcases/'+V.id,'DELETE');V=null;toast('Vitrine excluída');await vit();fillCh($('#sub'))})}
async function vpub(el){const ch=$('#v_ch').value;if(!ch)return toast('Selecione um canal','er');ls.set('pch_'+SID,ch);await busy(el,async()=>{const id=await vsave(),r=await api(`/showcases/${id}/publish`,'POST',{channelId:ch});toast('Vitrine '+(r.result||'publicada')+'!')})}
async function vtest(el){await busy(el,async()=>{const id=await vsave();$('#vrep').innerHTML='Testando…';const r=await api(`/showcases/${id}/test`,'POST',{mode:$('#v_m').value,userId:$('#v_u').value.trim()});
 $('#vrep').innerHTML=r.steps.map(s=>`<div class="${s.ok?'ok':'er'}">${s.ok?'✅':'❌'} ${esc(s.step)} — ${esc(s.detail)}</div>`).join('')})}

/* ---------- Cupons ---------- */
async function cup(){const[c,p]=await Promise.all([api('/coupons'),api('/products')]);PRODS=p;
 $('#m').innerHTML=`<div class=card><h2>Adicionar cupom</h2><div class=f><div><label>Código</label><input id=cc placeholder="PROMO10" autocomplete=off></div><div><label>% de desconto</label><input id=cp type=number min=1 max=100 placeholder="10"></div><div><label>Usos totais (vazio = ∞)</label><input id=cu type=number min=1></div></div>
 <label>Vale para (nenhum marcado = todos os produtos)</label><div class=pick>${p.map(x=>`<label class=chk><input type=checkbox class=cpk value=${x.id}> #${x.id} ${esc(x.name)}</label>`).join('')||'<span class=mt>Sem produtos</span>'}</div>
 <label class=chk><input type=checkbox id=co1 checked> Uso único por usuário</label><button class=b data-act=cupadd>+ Adicionar cupom</button></div>
 <div class="card tw"><table><thead><tr><th>Código</th><th>Desconto</th><th>Usos restantes</th><th>Aplica-se a</th><th>Por usuário</th><th></th></tr></thead><tbody>${c.map(x=>`<tr id=cp${x.id}><td><b class=mono>${esc(x.code)}</b></td><td>${x.percent}%</td><td>${x.uses_left<0?'∞':x.uses_left}</td><td>${x.product_ids.length?x.product_ids.map(i=>'#'+i).join(', '):'Todos'}</td><td>${x.once_per_user?'1 uso':'ilimitado'}</td><td><button class="b d sm" data-act=cupdel data-id=${x.id} data-code="${esc(x.code)}">🗑 Remover</button></td></tr>`).join('')||'<tr><td colspan=6 class=empty>Nenhum cupom cadastrado.</td></tr>'}</tbody></table></div>
 <p class=mt><small>Regra: 1 cupom por pedido; no carrinho o cliente pode adicionar ou remover.</small></p>`}
async function cupadd(el){await busy(el,async()=>{const code=$('#cc').value.trim().toUpperCase();await api('/coupons','POST',{code,percent:$('#cp').value,uses:$('#cu').value,product_ids:$$('.cpk:checked').map(o=>+o.value),once_per_user:$('#co1').checked});toast(`Cupom ${code} adicionado`);await cup();const r=$$('#m tbody tr').find(t=>t.querySelector('b')?.textContent==code);r?.classList.add('flash')})}
async function cupdel(el){if(!await ask('Remover cupom '+el.dataset.code+'?','Clientes não poderão mais usar este cupom.','Remover',1))return;
 await busy(el,async()=>{await api('/coupons/'+el.dataset.id,'DELETE');$('#cp'+el.dataset.id)?.classList.add('gone');toast(`Cupom ${el.dataset.code} removido`);setTimeout(cup,300)})}

/* ---------- Pedidos & Carrinhos ---------- */
async function ord(){$('#m').innerHTML=pills([['all','Todos'],['paid','Pagos'],['pending','Carrinhos abertos'],['cancelled','Cancelados'],['cli','Clientes']],SUB.ord,'osub')+'<div id=osub></div>';await osub()}
async function osub(){const s=SUB.ord,m=$('#osub');
 if(s=='cli'){const c=await api('/customers');m.innerHTML=`<div class="card tw"><table><thead><tr><th>Cliente</th><th>ID</th><th>Compras</th><th>Total</th><th>Última</th></tr></thead><tbody>${c.map(x=>`<tr><td>${esc(x.username)}</td><td class=mono>${x.user_id}</td><td>${x.compras}</td><td>${brl(x.total)}</td><td>${dt(x.ultima)}</td></tr>`).join('')||'<tr><td colspan=5 class=empty>Sem clientes.</td></tr>'}</tbody></table></div>`;return}
 ORD=await api('/orders');const l=ORD.filter(x=>s=='all'||x.status==s);
 m.innerHTML=`<div class="card tw"><table><thead><tr><th>#</th><th>Cliente</th><th>Itens</th><th>Valor</th><th>Cupom</th><th>Status</th><th>Entrega</th><th>Data</th><th></th></tr></thead><tbody>
 ${l.map(x=>`<tr id=o${x.id}><td>${x.id}</td><td>${esc(x.username)}<br><small class=mt>${x.user_id}</small></td><td>${esc(x.items)}</td><td>${brl(x.amount)}</td><td>${esc(x.coupon||'-')}</td><td><span class="pill ${stc(x.status)}">${x.status=='pending'?'carrinho':x.status}</span></td><td>${x.delivered?'✅':'—'}</td><td>${dt(x.created_at)}</td>
 <td><div class=acts>${x.status=='paid'?`<button class="b s sm" data-act=rs data-id=${x.id}>Reenviar</button><button class="b s sm" data-act=fbk data-id=${x.id}>⭐ Pedir avaliação</button>`:x.status=='pending'?`${x.pix_code?`<button class="b s sm" data-act=cpx data-id=${x.id}>📋 Pix</button>`:''}<button class="b g sm" data-act=ap data-id=${x.id}>Aprovar</button><button class="b d sm" data-act=cn data-id=${x.id}>Cancelar</button>`:''}<button class="b s sm" data-act=dmb data-id=${x.id}>✉️</button></div></td></tr>`).join('')||'<tr><td colspan=9 class=empty>Nenhum pedido.</td></tr>'}</tbody></table></div>`}
const rs=el=>busy(el,async()=>{const r=await api(`/orders/${el.dataset.id}/resend`,'POST');toast(r.ok?'Entrega reenviada':'DM do comprador fechada',r.ok?'ok':'er')});
const ap=async el=>{if(await ask('Aprovar pedido #'+el.dataset.id+'?','Marca como pago e entrega ao cliente.','Aprovar'))await busy(el,async()=>{await api(`/orders/${el.dataset.id}/approve`,'POST');toast('Pedido aprovado e entregue');await osub()})};
const cn=async el=>{if(await ask('Cancelar pedido #'+el.dataset.id+'?','O estoque será devolvido.','Cancelar pedido',1))await busy(el,async()=>{await api(`/orders/${el.dataset.id}/cancel`,'POST');toast('Pedido cancelado');await osub()})};
const cpx=el=>{const c=ORD.find(x=>x.id==el.dataset.id).pix_code;navigator.clipboard.writeText(c).then(()=>toast('Pix copiado'),()=>prompt('Copie o Pix:',c))};
async function dmb(el){const d=$('#dlg');d.className='sm';d.innerHTML=`<h2>DM ao comprador #${el.dataset.id}</h2><textarea id=dmt rows=4 placeholder="Mensagem"></textarea><div class=foot><button class="b s" data-act=close>Cancelar</button><button class=b data-act=dmsend data-id=${el.dataset.id}>Enviar</button></div>`;d.showModal()}
const dmsend=el=>busy(el,async()=>{const r=await api('/dm/send','POST',{target:'buyer',orderId:el.dataset.id,text:$('#dmt').value});$('#dlg').close();toast('DM: '+JSON.stringify(r.result))});

/* ---------- Configurações da Loja ---------- */
const dmMx=dm=>`<div class=tw><table class=dmgrid><tr><th>Evento</th><th>Ativa</th><th>Comprador</th><th>Dono</th><th>Staff</th><th>Cargo (ID)</th></tr>${Object.entries(EVN).map(([k,n])=>{const c=dm?.[k]||{};return`<tr data-ev=${k}><td>${n}</td>${['on','buyer','owner','staff'].map(f=>`<td><input type=checkbox data-f=${f} ${c[f]?'checked':''}></td>`).join('')}<td><input data-f=role value="${esc(c.role||'')}"></td></tr>`}).join('')}</table></div>`;
const rdDm=root=>{const o={};$$('tr[data-ev]',root).forEach(tr=>{const c={};$$('[data-f]',tr).forEach(i=>c[i.dataset.f]=i.type=='checkbox'?i.checked:i.value.trim());o[tr.dataset.ev]=c});return o};
const storeForm=(s,adm)=>`<div data-g><div class=f><div><label>Nome</label><input name=n value="${esc(s.name||'')}"></div>
<div><label>guild_id (ID do servidor)</label><div class=selrow><input name=g value="${esc(s.guild_id||'')}" inputmode=numeric ${isAdmin()?'':'readonly'}><button type=button class="b s ic" data-act=chref title="Carregar canais deste servidor">↻</button></div></div>
<div><label>Cor</label><input name=c type=color value="${s.color||'#D4AF37'}"></div><div><label>Taxa Mercado Pago (%)</label><input name=fee type=number step=0.01 value="${s.fee_percent??0.99}"></div></div>
<div class=f><div><label>Canal de suporte/avisos</label>${chSel('text','sc_'+(s.id||0),s.support_channel,'sc')}</div><div><label>📁 Categoria (carrinhos/tickets)</label>${chSel('cat','ca_'+(s.id||0),s.category_id,'ca')}</div><div><label>⭐ Canal de avaliações</label>${chSel('text','fc_'+(s.id||0),s.feedback_channel,'fc')}</div><div><label>Rodapé padrão</label><input name=f value="${esc(s.footer||'')}"></div></div>
<div class=f><div><label>IDs da staff (vírgula)</label><input name=st value="${esc(s.staff_ids||'')}"></div>
<div><label>Token Mercado Pago ${s.mp_set?'(configurado — vazio mantém)':''}</label><input name=t type=password autocomplete=new-password placeholder="APP_USR-..."></div>
${adm?`<div><label>Senha do painel da loja ${s.panel_pw_set?'(definida — vazio mantém)':'(mín. 6)'}</label><input name=pp type=password autocomplete=new-password></div>`:''}</div>
${adm?`<div class=f><div><label>Status</label><select name=s><option value=active ${s.status!='suspended'?'selected':''}>Ativa</option><option value=suspended ${s.status=='suspended'?'selected':''}>Suspensa</option></select></div>
<div><label>Licença válida até</label><input name=l type=date value="${s.license_until?new Date(s.license_until).toISOString().slice(0,10):''}"></div></div>`:`<input type=hidden name=s value="${s.status||'active'}"><input type=hidden name=l value="${s.license_until?new Date(s.license_until).toISOString().slice(0,10):''}">`}</div>`;
const rdStore=r=>{const g=n=>r.querySelector(`[name=${n}]`)?.value??'';return{name:g('n'),guild_id:g('g'),color:g('c'),fee_percent:g('fee'),footer:g('f'),support_channel:g('sc'),feedback_channel:g('fc'),category_id:g('ca'),staff_ids:g('st'),status:g('s'),license_until:g('l'),mp_token:g('t'),panel_password:g('pp')}};
async function cfg(){const s=cur();$('#m').innerHTML=`<div class=card id=cf><h2>Loja: ${esc(s.name)}</h2>${storeForm(s,false)}<label class=chk><input type=checkbox id=mpc> Remover token do Mercado Pago</label>
<h3>Quem recebe DM, em qual evento</h3>${dmMx(s.dm)}<p class=mt><small>Comprador com DM fechada → o bot abre um canal privado (precisa de “Gerenciar Canais”). Cargo: aviso no canal de suporte.</small></p><button class=b data-act=svstore>💾 Salvar loja</button></div>
<div class=card><h2>Disparo manual de DM</h2><div class=f><select id=dt><option value=owner>Dono</option><option value=staff>Staff</option><option value=role>Cargo (canal de suporte)</option><option value=buyer>Comprador do pedido #</option><option value=user>ID de usuário</option></select><input id=dx placeholder="Nº do pedido ou ID do usuário"></div>
<textarea id=dm rows=3 placeholder="Mensagem"></textarea><br><br><button class=b data-act=sendDm>Enviar</button><pre id=dr class=mt></pre></div>`;fillCh($('#m'))}
const svstore=el=>busy(el,async()=>{const r=$('#cf');await api('/stores/'+SID,'PUT',{...rdStore(r),dm:rdDm(r),mp_clear:$('#mpc').checked});await loadStores();toast('Loja salva');await cfg();await loadCh(true)});
const sendDm=el=>busy(el,async()=>{const t=$('#dt').value,x=$('#dx').value.trim(),r=await api('/dm/send','POST',{target:t,orderId:x,userId:x,text:$('#dm').value});$('#dr').textContent=JSON.stringify(r.result);toast('DM processada')});

/* ---------- Admin Master / Lojas ---------- */
async function adm(){if(!isAdmin())return go('dash');await loadStores();
 $('#m').innerHTML=`<div class=row style="margin-bottom:14px"><button class=b data-act=snew>+ Nova loja</button><span class=mt><small>${STORES.length} loja(s) • somente superadmin</small></span></div>
 <div class="card tw"><table><thead><tr><th>#</th><th>Loja</th><th>Servidor</th><th>Status</th><th>Licença</th><th>MP</th><th>Taxa</th><th></th></tr></thead><tbody>${STORES.map(s=>{const exp=s.license_until&&s.license_until<Date.now();return`<tr id=s${s.id}><td>${s.id}</td><td><b style="color:${esc(s.color||'#D4AF37')}">◆</b> ${esc(s.name)}</td><td class=mono>${esc(s.guild_id||'—')}</td>
 <td><span class="pill ${s.status=='active'&&!exp?'ok':'er'}">${s.status=='active'?(exp?'vencida':'ativa'):'suspensa'}</span></td><td>${s.license_until?new Date(s.license_until).toLocaleDateString('pt-BR'):'sem limite'}</td><td>${s.mp_set?'✅':'—'}</td><td>${s.fee_percent??0.99}%</td>
 <td><div class=acts><button class="b s sm" data-act=suse data-id=${s.id}>Usar</button><button class="b s sm" data-act=sedit data-id=${s.id}>Editar</button><button class="b s sm" data-act=stog data-id=${s.id}>${s.status=='active'?'Suspender':'Reativar'}</button>${s.id!=1?`<button class="b d sm" data-act=sdel data-id=${s.id}>Excluir</button>`:''}</div></td></tr>`}).join('')}</tbody></table></div>`}
function sdlg(s,title,act){const d=$('#dlg');d.className='';d.innerHTML=`<h2>${title}</h2><div id=sf>${storeForm(s,true)}<h3>Regras de DM</h3>${dmMx(s.dm||DMD)}</div><div class=foot><button class="b s" data-act=close>Cancelar</button><button class=b data-act=${act} data-id=${s.id||0}>Salvar</button></div>`;d.showModal();fillCh(d);if(s.guild_id)loadCh(false,s.guild_id)}
const snew=()=>sdlg({},'Nova loja','ssave'),sedit=el=>sdlg(STORES.find(s=>s.id==el.dataset.id),'Editar loja #'+el.dataset.id,'ssave');
const ssave=el=>busy(el,async()=>{const id=+el.dataset.id,r=$('#sf'),b={...rdStore(r),dm:rdDm(r)},x=id?await api('/stores/'+id,'PUT',b):await api('/stores','POST',b);
 $('#dlg').close();await loadStores();if(!id){SID=x.id;ls.set('sid',SID);bar()}toast(id?'Loja atualizada':'Loja criada');await adm();flash('#s'+(x.id||id))});
const suse=el=>{SID=+el.dataset.id;ls.set('sid',SID);V=null;bar();CH.g='';toast('Loja ativa: '+cur().name);go('dash')};
const stog=el=>busy(el,async()=>{const s=STORES.find(x=>x.id==el.dataset.id),ns=s.status=='active'?'suspended':'active';
 await api('/stores/'+s.id,'PUT',{name:s.name,guild_id:s.guild_id||'',color:s.color||'#D4AF37',footer:s.footer||'',support_channel:s.support_channel||'',category_id:s.category_id||'',staff_ids:s.staff_ids||'',fee_percent:s.fee_percent,license_until:s.license_until?new Date(s.license_until).toISOString().slice(0,10):'',status:ns});
 await loadStores();toast(`Loja ${s.name} ${ns=='active'?'reativada':'suspensa'}`);await adm();flash('#s'+s.id)});
const sdel=async el=>{const s=STORES.find(x=>x.id==el.dataset.id);if(await ask('Excluir loja '+s.name+'?','Remove a loja e seus dados. Não pode ser desfeito.','Excluir',1))await busy(el,async()=>{await api('/stores/'+s.id,'DELETE');if(SID==s.id)SID=1;await loadStores();toast('Loja excluída');await adm()})};

/* ---------- eventos ---------- */
const ACT={fbk:el=>busy(el,async()=>{await api('/orders/'+el.dataset.id+'/feedback','POST');toast('Pedido de avaliação enviado na DM do comprador')}),tab:el=>go(el.dataset.t),logout:()=>logout(),close:()=>$('#dlg').close(),
 sub:async el=>{SUB.prod=el.dataset.k;$$('.pills button').forEach(b=>b.classList.toggle('on',b==el));await sub()},
 osub:async el=>{SUB.ord=el.dataset.k;$$('.pills button').forEach(b=>b.classList.toggle('on',b==el));await osub()},
 chref:el=>busy(el,async()=>{const c=await loadCh(true,guildFor(el));toast(c.err?c.err:`${c.channels.length} canais e ${c.categories.length} categorias carregados`,c.err?'er':'ok')}),
 fin:()=>{FIN={from:$('#ff').value,to:$('#ft').value,status:$('#fs').value,all:!!$('#fa')?.checked};dash()},
 upl:el=>busy(null,()=>upload(el,el.dataset.t)),
 kdel:(el,e)=>{e.preventDefault();kdel(el)},
 seed,pdel,ppost,cpost,cadd,cren,crensave,cdel,pedit,psave,kadd,vsave,vdel,vpub,vtest,cupadd,cupdel,rs,ap,cn,cpx,dmb,dmsend,svstore,sendDm,snew,sedit,ssave,suse,stog,sdel};
document.addEventListener('click',e=>{const el=e.target.closest('[data-act]');if(!el||el.tagName=='INPUT'||el.tagName=='SELECT')return;const f=ACT[el.dataset.act];if(f){f(el,e)}});
document.addEventListener('change',e=>{const el=e.target;if(el.matches('input[type=file][data-act=upl]'))ACT.upl(el);else if(el.matches('select[data-act=vload]'))vload(el);
 else if(el.id=='sw'){SID=+el.value;ls.set('sid',SID);V=null;CH.g='';bar();go(TAB)}
 else if(el.matches('[data-pch]'))ls.set('pch_'+SID,el.value);
 else if(el.matches('[name=g]')&&el.closest('[data-g]'))loadCh(true,el.value.trim()).then(()=>fillCh(el.closest('dialog')||$('#m')))});
document.addEventListener('input',e=>{const p=e.target.closest('[data-prev]');if(p)({pprev,vprev})[p.dataset.prev]?.()});
document.addEventListener('submit',e=>{const f=e.target;if(f.dataset.form=='login'){e.preventDefault();busy($('button',f),()=>doLogin(f))}});
if(T)init().catch(()=>showLogin());else showLogin();
window.__ok=1;
