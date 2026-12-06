import os
import re
import io
import base64
import uuid
import asyncio
import datetime

import aiohttp
import discord
from aiohttp import web
from discord import app_commands
from dotenv import load_dotenv

load_dotenv()

def _env(nome, padrao=""):
    """Pega só o 1º pedaço do valor (ignora texto de comentário colado por engano)."""
    p = (os.getenv(nome) or "").strip().split()
    return p[0] if p else padrao


def _env_int(nome):
    m = re.search(r"\d+", os.getenv(nome) or "")
    return int(m.group()) if m else 0


def _env_float(nome, padrao):
    m = re.search(r"\d+(?:[.,]\d+)?", os.getenv(nome) or "")
    return float(m.group().replace(",", ".")) if m else padrao


TOKEN = _env("DISCORD_TOKEN")
MP_TOKEN = _env("MP_ACCESS_TOKEN")
OWNER_ID = _env_int("OWNER_ID")
LOG_CHANNEL_ID = _env_int("LOG_CHANNEL_ID")
GUILD_ID = _env_int("GUILD_ID")
TAXA_MP = _env_float("TAXA_MP", 0.99)  # % que o Mercado Pago cobra no PIX
MINUTOS_EXPIRAR = 15

_faltando = [n for n, v in [("DISCORD_TOKEN", TOKEN), ("MP_ACCESS_TOKEN", MP_TOKEN), ("OWNER_ID", OWNER_ID)] if not v]
if _faltando:
    raise SystemExit("ERRO: faltam variaveis de ambiente no Render: " + ", ".join(_faltando))

from db import (db, TZ, brl, agora, inicio_dia, validar_cupom, aplicar_cupom, resumo,  # noqa: E402
                get_config, set_config)
from dashboard import make_app  # noqa: E402


# ---------------------------------------------------------- mercado pago
async def mp_criar_pix(valor: float, descricao: str, user_id: int) -> dict:
    tz = datetime.timezone(datetime.timedelta(hours=-3))
    exp = datetime.datetime.now(tz) + datetime.timedelta(minutes=MINUTOS_EXPIRAR)
    body = {
        "transaction_amount": round(valor, 2),
        "description": descricao[:200],
        "payment_method_id": "pix",
        "payer": {"email": f"cliente{user_id}@email.com"},
        "date_of_expiration": exp.strftime("%Y-%m-%dT%H:%M:%S.000-03:00"),
    }
    headers = {
        "Authorization": f"Bearer {MP_TOKEN}",
        "Content-Type": "application/json",
        "X-Idempotency-Key": str(uuid.uuid4()),
    }
    async with aiohttp.ClientSession() as s:
        async with s.post("https://api.mercadopago.com/v1/payments", json=body, headers=headers) as r:
            data = await r.json()
            if r.status not in (200, 201):
                raise RuntimeError(f"Mercado Pago {r.status}: {data}")
            return data


async def mp_status(payment_id: str) -> str:
    headers = {"Authorization": f"Bearer {MP_TOKEN}"}
    async with aiohttp.ClientSession() as s:
        async with s.get(f"https://api.mercadopago.com/v1/payments/{payment_id}", headers=headers) as r:
            data = await r.json()
            return data.get("status", "unknown")


# ------------------------------------------------------------------- bot
class Loja(discord.Client):
    def __init__(self):
        super().__init__(intents=discord.Intents.default())
        self.tree = app_commands.CommandTree(self)

    async def setup_hook(self):
        # site do dashboard (o Render precisa de uma porta aberta)
        runner = web.AppRunner(make_app(listar_categorias, listar_cargos, listar_canais, enviar_painel))
        await runner.setup()
        await web.TCPSite(runner, "0.0.0.0", int(os.getenv("PORT", "8080"))).start()
        print("Dashboard no ar.")

        self.add_view(PainelView())
        self.add_view(CartView())
        self.add_dynamic_items(BotaoProduto)
        asyncio.create_task(limpar_carrinhos())
        if GUILD_ID:
            g = discord.Object(id=GUILD_ID)
            self.tree.copy_global_to(guild=g)
            await self.tree.sync(guild=g)
        else:
            await self.tree.sync()
        await self.retomar_pendentes()

    async def retomar_pendentes(self):
        limite = (datetime.datetime.now(TZ) - datetime.timedelta(days=1)).strftime("%Y-%m-%d %H:%M:%S")
        for v in db.execute("SELECT id FROM vendas WHERE status='pendente' AND criado_em > ?", (limite,)):
            asyncio.create_task(aguardar_pagamento(v["id"]))

    async def on_ready(self):
        print(f"Online como {self.user} ({self.user.id})")


bot = Loja()


async def log(msg: str):
    if LOG_CHANNEL_ID:
        ch = bot.get_channel(LOG_CHANNEL_ID)
        if ch:
            await ch.send(msg)


async def entregar(venda_id: int) -> bool:
    """Entrega o produto por DM. A troca de status é atômica (não entrega duas vezes)."""
    cur = db.execute(
        "UPDATE vendas SET status='entregue' WHERE id=? AND status IN ('pendente','pago')", (venda_id,)
    )
    db.commit()
    if cur.rowcount == 0:
        return False
    v = db.execute("SELECT * FROM vendas WHERE id=?", (venda_id,)).fetchone()
    p = db.execute("SELECT * FROM produtos WHERE id=?", (v["produto_id"],)).fetchone()
    if not p:
        db.execute("UPDATE vendas SET status='pago' WHERE id=?", (venda_id,))
        db.commit()
        await log(f"⚠️ Venda #{venda_id} paga, mas o produto foi apagado. Entregue manualmente a <@{v['user_id']}>.")
        return False
    try:
        user = await bot.fetch_user(v["user_id"])
        emb = discord.Embed(
            title="✅ Pagamento aprovado!",
            description=f"**{p['nome']}** — {v['qtd']}x\n\n{p['entrega']}",
            color=discord.Color.green(),
        )
        await user.send(embed=emb)
        ok = True
    except (discord.Forbidden, discord.HTTPException):
        ok = False
        db.execute("UPDATE vendas SET status='pago' WHERE id=?", (venda_id,))
        db.commit()

    msg = f"💰 Venda #{venda_id}: **{v['produto_nome']} {v['qtd']}x** — {brl(v['valor'])} — <@{v['user_id']}>"
    if v["cupom"]:
        msg += f" (cupom `{v['cupom']}`)"
    if not ok:
        msg += f"\n⚠️ DM fechada! Use `/entregar {venda_id}` depois que ele abrir a DM."
    await log(msg)
    if p["cargo_id"]:
        await dar_cargo(v["user_id"], p["cargo_id"], venda_id)
    if ok:
        asyncio.create_task(finalizar_carrinho(venda_id, "✅ Pagamento confirmado! Enviei o produto na sua **DM**. Este canal fecha em 20s.", 20))
    else:
        asyncio.create_task(finalizar_carrinho(venda_id, "✅ Pagamento confirmado, mas **não consegui enviar DM**. Abra suas DMs e chame o dono. Canal fecha em 5 min.", 300))
    return ok


async def aguardar_pagamento(venda_id: int):
    v = db.execute("SELECT * FROM vendas WHERE id=?", (venda_id,)).fetchone()
    for _ in range(MINUTOS_EXPIRAR * 6 + 6):  # confere a cada 10s
        await asyncio.sleep(10)
        try:
            st = await mp_status(v["payment_id"])
        except Exception as e:
            print("erro status:", e)
            continue
        if st == "approved":
            await entregar(venda_id)
            return
        if st in ("cancelled", "rejected", "expired", "refunded"):
            break
    cur = db.execute("UPDATE vendas SET status='expirado' WHERE id=? AND status='pendente'", (venda_id,))
    if cur.rowcount and v["cupom"]:  # devolve o uso do cupom
        db.execute("UPDATE cupons SET usos=MAX(usos-1,0) WHERE codigo=?", (v["cupom"],))
    db.commit()
    if cur.rowcount:
        await finalizar_carrinho(venda_id, "⏰ Pagamento expirado. Fechando o carrinho.", 10)


# --------------------------------------------------------- painel / carrinho
def get_cart(channel_id):
    return db.execute(
        "SELECT * FROM carrinhos WHERE channel_id=? AND status IN ('aberto','pagando')", (channel_id,)
    ).fetchone()


def calc_cart(cart):
    p = db.execute("SELECT * FROM produtos WHERE id=?", (cart["produto_id"],)).fetchone()
    if not p:
        return None
    c, _ = validar_cupom(cart["cupom"]) if cart["cupom"] else (None, None)
    subtotal = round(p["preco"] * cart["qtd"], 2)
    total, desc = aplicar_cupom(subtotal, c)
    return p, c, subtotal, total, desc


def cart_embed(cart) -> discord.Embed:
    r = calc_cart(cart)
    if not r:
        return discord.Embed(title="Produto indisponível", color=discord.Color.red())
    p, c, subtotal, total, desc = r
    e = discord.Embed(
        title=f"🛒 {p['nome']} {cart['qtd']}x",
        description=p["descricao"] or None,
        color=discord.Color.from_rgb(0, 229, 255),
    )
    e.add_field(name="Unidade", value=brl(p["preco"]))
    e.add_field(name="Quantidade", value=f"{cart['qtd']}x")
    e.add_field(name="Subtotal", value=brl(subtotal))
    if cart["cupom"]:
        e.add_field(name=f"🏷️ Cupom {cart['cupom']}", value=f"-{brl(desc)}" if c else "inválido")
    e.add_field(name="Total", value=f"**{brl(total)}**", inline=False)
    e.set_footer(text=f"Apenas 1 cupom por pedido • PIX expira em {MINUTOS_EXPIRAR} min depois de gerado")
    return e


def cart_view(p) -> "CartView":
    v = CartView()
    if not p["multiplo"]:  # produto de 1 unidade: sem botões +/-
        v.remove_item(v.menos)
        v.remove_item(v.mais)
    return v


async def finalizar_carrinho(venda_id: int, texto: str, delay: int = 20):
    cart = db.execute("SELECT * FROM carrinhos WHERE venda_id=?", (venda_id,)).fetchone()
    if not cart:
        return
    db.execute("UPDATE carrinhos SET status='fechado' WHERE id=?", (cart["id"],))
    db.commit()
    ch = bot.get_channel(cart["channel_id"])
    if not ch:
        return
    try:
        await ch.send(texto)
        await asyncio.sleep(delay)
        await ch.delete(reason="Carrinho finalizado")
    except discord.HTTPException:
        pass


async def limpar_carrinhos():
    """Fecha carrinhos abertos e parados há mais de 30 minutos."""
    await bot.wait_until_ready()
    while True:
        try:
            corte = (datetime.datetime.now(TZ) - datetime.timedelta(minutes=30)).strftime("%Y-%m-%d %H:%M:%S")
            for c in db.execute("SELECT * FROM carrinhos WHERE status='aberto' AND criado_em < ?", (corte,)).fetchall():
                db.execute("UPDATE carrinhos SET status='fechado' WHERE id=?", (c["id"],))
                db.commit()
                ch = bot.get_channel(c["channel_id"])
                if ch:
                    await ch.delete(reason="Carrinho inativo")
        except Exception as e:
            print("limpeza de carrinhos:", e)
        await asyncio.sleep(300)


class CupomModal(discord.ui.Modal, title="Cupom de desconto"):
    codigo = discord.ui.TextInput(label="Código do cupom", max_length=30)

    async def on_submit(self, interaction: discord.Interaction):
        cart = get_cart(interaction.channel_id)
        if not cart or cart["status"] != "aberto":
            return await interaction.response.send_message("Carrinho indisponível.", ephemeral=True)
        if cart["cupom"]:
            return await interaction.response.send_message("Esse pedido já tem um cupom (apenas 1 por pedido).", ephemeral=True)
        c, erro = validar_cupom(self.codigo.value)
        if erro:
            return await interaction.response.send_message(f"❌ {erro}", ephemeral=True)
        db.execute("UPDATE carrinhos SET cupom=? WHERE id=?", (c["codigo"], cart["id"]))
        db.commit()
        cart = get_cart(interaction.channel_id)
        p = db.execute("SELECT * FROM produtos WHERE id=?", (cart["produto_id"],)).fetchone()
        await interaction.response.edit_message(embed=cart_embed(cart), view=cart_view(p))


class CartView(discord.ui.View):
    """View persistente: todo o estado do carrinho fica no banco, então sobrevive a reinícios."""

    def __init__(self):
        super().__init__(timeout=None)

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        cart = get_cart(interaction.channel_id)
        if not cart:
            await interaction.response.send_message("Esse carrinho não está mais ativo.", ephemeral=True)
            return False
        if interaction.user.id not in (cart["user_id"], OWNER_ID):
            await interaction.response.send_message("Esse carrinho não é seu.", ephemeral=True)
            return False
        return True

    async def _qtd(self, interaction: discord.Interaction, delta: int):
        cart = get_cart(interaction.channel_id)
        if cart["status"] != "aberto":
            return await interaction.response.send_message("Pagamento em andamento.", ephemeral=True)
        p = db.execute("SELECT * FROM produtos WHERE id=?", (cart["produto_id"],)).fetchone()
        if not p or not p["multiplo"]:
            return await interaction.response.send_message("Esse produto é de 1 unidade.", ephemeral=True)
        nova = min(max(cart["qtd"] + delta, 1), p["max_qtd"] or 10)
        db.execute("UPDATE carrinhos SET qtd=? WHERE id=?", (nova, cart["id"]))
        db.commit()
        cart = get_cart(interaction.channel_id)
        await interaction.response.edit_message(embed=cart_embed(cart), view=cart_view(p))

    @discord.ui.button(label="−", style=discord.ButtonStyle.secondary, custom_id="cart:menos", row=0)
    async def menos(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self._qtd(interaction, -1)

    @discord.ui.button(label="+", style=discord.ButtonStyle.secondary, custom_id="cart:mais", row=0)
    async def mais(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self._qtd(interaction, +1)

    @discord.ui.button(label="Cupom", emoji="🏷️", style=discord.ButtonStyle.primary, custom_id="cart:cupom", row=1)
    async def cupom_btn(self, interaction: discord.Interaction, button: discord.ui.Button):
        cart = get_cart(interaction.channel_id)
        if cart["status"] != "aberto":
            return await interaction.response.send_message("Pagamento em andamento.", ephemeral=True)
        if cart["cupom"]:
            return await interaction.response.send_message("Esse pedido já tem um cupom (apenas 1 por pedido).", ephemeral=True)
        await interaction.response.send_modal(CupomModal())

    @discord.ui.button(label="Pagar com PIX", emoji="💳", style=discord.ButtonStyle.success, custom_id="cart:pagar", row=1)
    async def pagar(self, interaction: discord.Interaction, button: discord.ui.Button):
        cart = get_cart(interaction.channel_id)
        if cart["status"] != "aberto":
            return await interaction.response.send_message("O pagamento já foi gerado, veja acima.", ephemeral=True)
        # trava imediatamente para evitar clique duplo
        db.execute("UPDATE carrinhos SET status='pagando' WHERE id=?", (cart["id"],))
        db.commit()
        await interaction.response.defer()

        def destravar():
            db.execute("UPDATE carrinhos SET status='aberto' WHERE id=?", (cart["id"],))
            db.commit()

        r = calc_cart(cart)
        p = r[0] if r else None
        if not p or not p["ativo"]:
            destravar()
            return await interaction.followup.send("Produto indisponível.", ephemeral=True)
        c, erro = validar_cupom(cart["cupom"]) if cart["cupom"] else (None, None)
        if erro:
            db.execute("UPDATE carrinhos SET cupom=NULL WHERE id=?", (cart["id"],))
            db.commit()
            destravar()
            return await interaction.followup.send(f"❌ {erro} O cupom foi removido do pedido.", ephemeral=True)
        qtd = cart["qtd"]
        subtotal = round(p["preco"] * qtd, 2)
        final, desc = aplicar_cupom(subtotal, c)
        gratis = final < 0.01
        taxa = 0.0 if gratis else round(final * TAXA_MP / 100, 2)

        def registrar(payment_id):
            cur = db.execute(
                """INSERT INTO vendas(payment_id,user_id,produto_id,produto_nome,qtd,valor,custo,taxa,cupom,desconto,criado_em)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                (payment_id, cart["user_id"], p["id"], p["nome"], qtd, 0.0 if gratis else final,
                 round((p["custo"] or 0) * qtd, 2), taxa, c["codigo"] if c else None, desc, agora()),
            )
            if c:
                db.execute("UPDATE cupons SET usos=usos+1 WHERE codigo=?", (c["codigo"],))
            db.execute("UPDATE carrinhos SET venda_id=? WHERE id=?", (cur.lastrowid, cart["id"]))
            db.commit()
            return cur.lastrowid

        if gratis:  # cupom de 100%
            vid = registrar(f"free-{uuid.uuid4()}")
            await interaction.followup.send("🎁 Cupom aplicado! Liberando seu produto...")
            await entregar(vid)
            return

        try:
            pag = await mp_criar_pix(final, f"{p['nome']} {qtd}x", cart["user_id"])
        except Exception as e:
            print(e)
            destravar()
            return await interaction.followup.send("❌ Erro ao gerar o PIX. Tente de novo em instantes.", ephemeral=True)

        td = pag["point_of_interaction"]["transaction_data"]
        vid = registrar(str(pag["id"]))
        emb = discord.Embed(
            title=f"💳 Pague {brl(final)} via PIX",
            description=(
                f"**{p['nome']} {qtd}x**\n"
                "Escaneie o **QR Code** ou use o **PIX copia e cola** abaixo.\n"
                f"Expira em {MINUTOS_EXPIRAR} minutos. A entrega é automática por **DM** (deixe suas DMs abertas)."
            ),
            color=discord.Color.green(),
        )
        emb.set_image(url="attachment://qrcode.png")
        arq = discord.File(io.BytesIO(base64.b64decode(td["qr_code_base64"])), "qrcode.png")
        await interaction.followup.send(embed=emb, file=arq)
        await interaction.followup.send(f"```{td['qr_code']}```")
        asyncio.create_task(aguardar_pagamento(vid))

    @discord.ui.button(label="Cancelar", emoji="✖️", style=discord.ButtonStyle.danger, custom_id="cart:fechar", row=1)
    async def fechar(self, interaction: discord.Interaction, button: discord.ui.Button):
        cart = get_cart(interaction.channel_id)
        db.execute("UPDATE carrinhos SET status='fechado' WHERE id=?", (cart["id"],))
        db.commit()
        await interaction.response.send_message("Carrinho cancelado. Fechando o canal...")
        await asyncio.sleep(3)
        try:
            await interaction.channel.delete(reason="Carrinho cancelado")
        except discord.HTTPException:
            pass


class ProdutoSelect(discord.ui.Select):
    def __init__(self, produtos):
        opts = [
            discord.SelectOption(
                label=p["nome"][:100], value=str(p["id"]),
                description=f"{brl(p['preco'])} — {p['descricao']}"[:100],
            )
            for p in produtos[:25]
        ]
        super().__init__(placeholder="Escolha um produto...", options=opts)

    async def callback(self, interaction: discord.Interaction):
        await abrir_carrinho(interaction, int(self.values[0]))


async def abrir_carrinho(interaction: discord.Interaction, produto_id: int):
    await interaction.response.defer(ephemeral=True, thinking=True)
    guild, user = interaction.guild, interaction.user
    if not guild:
        return await interaction.followup.send("Use no servidor.", ephemeral=True)
    p = db.execute("SELECT * FROM produtos WHERE id=? AND ativo=1", (produto_id,)).fetchone()
    if not p:
        return await interaction.followup.send("Produto indisponível.", ephemeral=True)

    aberto = db.execute(
        "SELECT * FROM carrinhos WHERE user_id=? AND status IN ('aberto','pagando')", (user.id,)
    ).fetchone()
    if aberto:
        if guild.get_channel(aberto["channel_id"]):
            return await interaction.followup.send(
                f"Você já tem um carrinho aberto: <#{aberto['channel_id']}>. Finalize ou cancele antes de abrir outro.",
                ephemeral=True,
            )
        db.execute("UPDATE carrinhos SET status='fechado' WHERE id=?", (aberto["id"],))
        db.commit()

    cat_id = get_config("categoria_id", "")
    categoria = guild.get_channel(int(cat_id)) if cat_id.isdigit() else None
    if not isinstance(categoria, discord.CategoryChannel):
        categoria = None
    perm = discord.PermissionOverwrite(view_channel=True, send_messages=True, read_message_history=True,
                                       attach_files=True, embed_links=True)
    overwrites = {
        guild.default_role: discord.PermissionOverwrite(view_channel=False),
        user: perm,
        guild.me: discord.PermissionOverwrite(view_channel=True, send_messages=True, manage_channels=True,
                                              embed_links=True, attach_files=True, read_message_history=True),
    }
    dono = guild.get_member(OWNER_ID)
    if dono:
        overwrites[dono] = perm
    nome = re.sub(r"[^a-z0-9]", "", user.name.lower())[:20] or str(user.id)
    try:
        ch = await guild.create_text_channel(
            f"carrinho-{nome}", category=categoria, overwrites=overwrites,
            topic=f"Carrinho de {user} — {p['nome']}", reason="Novo carrinho de compra",
        )
    except discord.Forbidden:
        return await interaction.followup.send(
            "❌ Não consegui criar o carrinho (o bot precisa da permissão **Gerenciar Canais**).", ephemeral=True
        )
    db.execute(
        "INSERT INTO carrinhos(channel_id,user_id,produto_id,criado_em) VALUES(?,?,?,?)",
        (ch.id, user.id, p["id"], agora()),
    )
    db.commit()
    cart = get_cart(ch.id)
    await ch.send(content=user.mention, embed=cart_embed(cart), view=cart_view(p))
    await interaction.followup.send(f"🛒 Carrinho criado: {ch.mention}", ephemeral=True)


class ProdutoSelectView(discord.ui.View):
    def __init__(self, produtos):
        super().__init__(timeout=300)
        self.add_item(ProdutoSelect(produtos))


class PainelView(discord.ui.View):
    def __init__(self):
        super().__init__(timeout=None)

    @discord.ui.button(label="Comprar", emoji="🛒", style=discord.ButtonStyle.success, custom_id="loja:comprar")
    async def comprar(self, interaction: discord.Interaction, button: discord.ui.Button):
        prods = db.execute("SELECT * FROM produtos WHERE ativo=1 ORDER BY id").fetchall()
        if not prods:
            return await interaction.response.send_message("Nenhum produto disponível.", ephemeral=True)
        await interaction.response.send_message("Escolha o que deseja:", view=ProdutoSelectView(prods), ephemeral=True)


class BotaoProduto(discord.ui.DynamicItem[discord.ui.Button], template=r"loja:produto:(?P<id>[0-9]+)"):
    """Botão Comprar de um produto enviado separado. Continua funcionando após reiniciar."""

    def __init__(self, produto_id: int):
        super().__init__(discord.ui.Button(label="Comprar", emoji="🛒", style=discord.ButtonStyle.success,
                                           custom_id=f"loja:produto:{produto_id}"))
        self.produto_id = produto_id

    @classmethod
    async def from_custom_id(cls, interaction, item, match):
        return cls(int(match["id"]))

    async def callback(self, interaction: discord.Interaction):
        await abrir_carrinho(interaction, self.produto_id)


# ------------------------------------------------- envio de painel pelo site
async def enviar_painel(canal_id: int, modo: str, titulo: str, texto: str, imagem: str, ids: list) -> int:
    if not bot.is_ready():
        raise ValueError("O bot ainda está conectando. Tente de novo em instantes.")
    g = servidor()
    canal = g.get_channel(canal_id) if g else None
    if not isinstance(canal, discord.TextChannel):
        raise ValueError("Canal não encontrado.")
    rows = db.execute("SELECT * FROM produtos WHERE ativo=1 ORDER BY id").fetchall()
    if modo == "produtos":
        rows = [p for p in rows if p["id"] in ids]
    if not rows:
        raise ValueError("Nenhum produto ativo para enviar.")
    cor = discord.Color.green()
    enviados = 0
    try:
        if modo == "painel":
            emb = discord.Embed(title=titulo or "🛒 Loja", color=cor,
                                description=texto or "Clique em **Comprar**, escolha o produto e pague via PIX. Entrega automática!")
            for p in rows[:25]:
                emb.add_field(name=f"{p['nome']} — {brl(p['preco'])}"[:256], value=p["descricao"] or "—", inline=False)
            if imagem:
                emb.set_image(url=imagem)
            await canal.send(embed=emb, view=PainelView())
            return 1
        if titulo or texto or imagem:
            emb = discord.Embed(title=titulo or None, description=texto or None, color=cor)
            if imagem:
                emb.set_image(url=imagem)
            await canal.send(embed=emb)
            enviados += 1
        for p in rows:
            linhas = [p["descricao"]] if p["descricao"] else []
            linhas.append(f"💰 **{brl(p['preco'])}**" + (f" · 🔢 até {p['max_qtd']}x" if p["multiplo"] else ""))
            emb = discord.Embed(title=p["nome"][:256], description="\n".join(linhas), color=cor)
            if (p["imagem"] or "").startswith(("http://", "https://")):
                emb.set_image(url=p["imagem"])
            view = discord.ui.View(timeout=None)
            view.add_item(BotaoProduto(p["id"]))
            if (p["demo"] or "").startswith(("http://", "https://")):
                view.add_item(discord.ui.Button(label="Demonstração", emoji="👀", url=p["demo"]))
            await canal.send(embed=emb, view=view)
            enviados += 1
    except discord.Forbidden:
        raise ValueError("O bot não tem permissão para enviar mensagens/embeds nesse canal.")
    except discord.HTTPException as e:
        raise ValueError(f"O Discord recusou o envio ({enviados} mensagem(ns) já enviada(s)): {e.text}")
    return enviados


# ---------------------------------------------------- comandos (só o dono)
def so_dono():
    async def check(interaction: discord.Interaction) -> bool:
        return interaction.user.id == OWNER_ID
    return app_commands.check(check)


@bot.tree.error
async def on_error(interaction: discord.Interaction, error: app_commands.AppCommandError):
    if isinstance(error, app_commands.CheckFailure):
        msg = "🚫 Esse bot é privado."
    else:
        print(error)
        msg = f"Erro: {error}"
    if interaction.response.is_done():
        await interaction.followup.send(msg, ephemeral=True)
    else:
        await interaction.response.send_message(msg, ephemeral=True)


@bot.tree.command(name="produto_add", description="Adiciona um produto/pack")
@app_commands.describe(nome="Nome", preco="Preço de venda (unidade) em R$", entrega="Link ou texto entregue ao cliente",
                       descricao="Descrição curta", custo="Quanto custa pra você (para calcular lucro)",
                       multiplo="Cliente pode comprar várias unidades (+/-)?", max_qtd="Máximo de unidades por pedido",
                       cargo="Cargo dado ao comprador")
@so_dono()
async def produto_add(i: discord.Interaction, nome: str, preco: float, entrega: str, descricao: str = "",
                      custo: float = 0.0, multiplo: bool = False, max_qtd: app_commands.Range[int, 1, 100] = 10,
                      cargo: discord.Role = None):
    cur = db.execute("INSERT INTO produtos(nome,preco,custo,descricao,entrega,multiplo,max_qtd,cargo_id) VALUES(?,?,?,?,?,?,?,?)",
                     (nome, preco, custo, descricao, entrega, int(multiplo), max_qtd, cargo.id if cargo else 0))
    db.commit()
    await i.response.send_message(f"✅ **{nome}** criado com ID `{cur.lastrowid}`.", ephemeral=True)


@bot.tree.command(name="produto_editar", description="Edita um produto")
@so_dono()
async def produto_editar(i: discord.Interaction, id: int, nome: str = None, preco: float = None, custo: float = None,
                         descricao: str = None, entrega: str = None, ativo: bool = None, multiplo: bool = None,
                         max_qtd: app_commands.Range[int, 1, 100] = None, cargo: discord.Role = None,
                         remover_cargo: bool = False):
    campos = {"nome": nome, "preco": preco, "custo": custo, "descricao": descricao, "entrega": entrega,
              "ativo": None if ativo is None else int(ativo), "multiplo": None if multiplo is None else int(multiplo),
              "max_qtd": max_qtd, "cargo_id": 0 if remover_cargo else (cargo.id if cargo else None)}
    campos = {k: v for k, v in campos.items() if v is not None}
    if not campos:
        return await i.response.send_message("Nada para alterar.", ephemeral=True)
    sets = ", ".join(f"{k}=?" for k in campos)
    cur = db.execute(f"UPDATE produtos SET {sets} WHERE id=?", (*campos.values(), id))
    db.commit()
    await i.response.send_message("✅ Atualizado." if cur.rowcount else "ID não encontrado.", ephemeral=True)


@bot.tree.command(name="produto_remover", description="Remove um produto")
@so_dono()
async def produto_remover(i: discord.Interaction, id: int):
    cur = db.execute("DELETE FROM produtos WHERE id=?", (id,))
    db.commit()
    await i.response.send_message("🗑️ Removido." if cur.rowcount else "ID não encontrado.", ephemeral=True)


@bot.tree.command(name="produtos", description="Lista todos os produtos (só você vê)")
@so_dono()
async def produtos(i: discord.Interaction):
    rows = db.execute("SELECT * FROM produtos ORDER BY id").fetchall()
    if not rows:
        return await i.response.send_message("Nenhum produto cadastrado.", ephemeral=True)
    linhas = [
        f"`{p['id']}` {'🟢' if p['ativo'] else '🔴'} **{p['nome']}** — {brl(p['preco'])} (custo {brl(p['custo'] or 0)}){' · até ' + str(p['max_qtd']) + 'x' if p['multiplo'] else ''}{' · cargo <@&' + str(p['cargo_id']) + '>' if p['cargo_id'] else ''}\n└ {p['descricao'] or 'sem descrição'}"
        for p in rows
    ]
    await i.response.send_message("\n".join(linhas)[:2000], ephemeral=True)


@bot.tree.command(name="painel", description="Envia o painel de vendas no canal")
@so_dono()
async def painel(i: discord.Interaction, titulo: str = "🛒 Loja",
                 texto: str = "Clique em **Comprar**, escolha o produto e pague via PIX. Entrega automática!"):
    rows = db.execute("SELECT * FROM produtos WHERE ativo=1 ORDER BY id").fetchall()
    emb = discord.Embed(title=titulo, description=texto, color=discord.Color.green())
    for p in rows[:25]:
        emb.add_field(name=f"{p['nome']} — {brl(p['preco'])}", value=p["descricao"] or "—", inline=False)
    await i.channel.send(embed=emb, view=PainelView())
    await i.response.send_message("✅ Painel enviado.", ephemeral=True)


@bot.tree.command(name="limpar", description="Apaga mensagens do canal")
@app_commands.describe(quantidade="1 a 100")
@so_dono()
async def limpar(i: discord.Interaction, quantidade: app_commands.Range[int, 1, 100] = 100):
    await i.response.defer(ephemeral=True)
    apagadas = await i.channel.purge(limit=quantidade)
    await i.followup.send(f"🧹 {len(apagadas)} mensagens apagadas.", ephemeral=True)


@bot.tree.command(name="vendas", description="Resumo de vendas e lucro")
@so_dono()
async def vendas(i: discord.Interaction):
    def linha(nome, r):
        return f"**{nome}:** {r['n']} vendas · receita {brl(r['receita'])} · lucro {brl(r['lucro'])}"
    ult = db.execute("SELECT * FROM vendas ORDER BY id DESC LIMIT 8").fetchall()
    txt = "\n".join([linha("Hoje", resumo(inicio_dia(0))), linha("7 dias", resumo(inicio_dia(6))),
                     linha("Total", resumo("")), "", "**Últimas:**"] +
                    [f"`#{v['id']}` {v['produto_nome']} {v['qtd']}x — {brl(v['valor'])} — <@{v['user_id']}> — {v['status']}" for v in ult])
    await i.response.send_message(txt[:2000], ephemeral=True)


@bot.tree.command(name="entregar", description="Entrega manualmente uma venda paga")
@so_dono()
async def entregar_cmd(i: discord.Interaction, venda_id: int):
    v = db.execute("SELECT * FROM vendas WHERE id=?", (venda_id,)).fetchone()
    if not v:
        return await i.response.send_message("Venda não encontrada.", ephemeral=True)
    await i.response.defer(ephemeral=True)
    if not str(v["payment_id"]).startswith("free-"):
        st = await mp_status(v["payment_id"])
        if st != "approved":
            return await i.followup.send(f"Pagamento não aprovado no Mercado Pago (status: {st}).", ephemeral=True)
    db.execute("UPDATE vendas SET status='pago' WHERE id=?", (venda_id,))
    db.commit()
    ok = await entregar(venda_id)
    await i.followup.send("✅ Entregue." if ok else "⚠️ Não consegui enviar DM (fechada?).", ephemeral=True)


@bot.tree.command(name="cupom_criar", description="Cria um cupom de desconto")
@app_commands.describe(codigo="Ex: PROMO10", tipo="Percentual ou valor fixo", valor="10 = 10% ou R$10",
                       usos_max="Limite de usos (0 = ilimitado)")
@app_commands.choices(tipo=[app_commands.Choice(name="Percentual (%)", value="percent"),
                            app_commands.Choice(name="Valor fixo (R$)", value="fixo")])
@so_dono()
async def cupom_criar(i: discord.Interaction, codigo: str, tipo: app_commands.Choice[str], valor: float, usos_max: int = 0):
    codigo = codigo.strip().upper()
    if valor <= 0 or (tipo.value == "percent" and valor > 100):
        return await i.response.send_message("Valor inválido.", ephemeral=True)
    try:
        db.execute("INSERT INTO cupons(codigo,tipo,valor,usos_max) VALUES(?,?,?,?)", (codigo, tipo.value, valor, usos_max))
        db.commit()
    except Exception:
        return await i.response.send_message("Esse cupom já existe.", ephemeral=True)
    await i.response.send_message(f"🏷️ Cupom `{codigo}` criado.", ephemeral=True)


@bot.tree.command(name="cupom_remover", description="Remove um cupom")
@so_dono()
async def cupom_remover(i: discord.Interaction, codigo: str):
    cur = db.execute("DELETE FROM cupons WHERE codigo=?", (codigo.strip().upper(),))
    db.commit()
    await i.response.send_message("🗑️ Removido." if cur.rowcount else "Cupom não encontrado.", ephemeral=True)


@bot.tree.command(name="cupons", description="Lista os cupons")
@so_dono()
async def cupons(i: discord.Interaction):
    rows = db.execute("SELECT * FROM cupons ORDER BY codigo").fetchall()
    if not rows:
        return await i.response.send_message("Nenhum cupom.", ephemeral=True)
    linhas = [
        f"{'🟢' if c['ativo'] else '🔴'} `{c['codigo']}` — {c['valor']:g}{'%' if c['tipo']=='percent' else ' R$'} — "
        f"{c['usos']}/{c['usos_max'] or '∞'} usos" for c in rows
    ]
    await i.response.send_message("\n".join(linhas)[:2000], ephemeral=True)


async def dar_cargo(user_id: int, cargo_id: int, venda_id: int):
    """Dá ao comprador o cargo configurado no produto."""
    cart = db.execute("SELECT channel_id FROM carrinhos WHERE venda_id=?", (venda_id,)).fetchone()
    ch = bot.get_channel(cart["channel_id"]) if cart else None
    guild = ch.guild if ch else (bot.get_guild(GUILD_ID) if GUILD_ID else (bot.guilds[0] if bot.guilds else None))
    if not guild:
        return await log(f"⚠️ Venda #{venda_id}: não achei o servidor para dar o cargo.")
    role = guild.get_role(int(cargo_id))
    if not role:
        return await log(f"⚠️ Venda #{venda_id}: o cargo configurado no produto não existe mais.")
    try:
        member = await guild.fetch_member(user_id)
        await member.add_roles(role, reason=f"Compra #{venda_id}")
        await log(f"🎖️ Venda #{venda_id}: cargo **{role.name}** entregue a <@{user_id}>.")
    except discord.NotFound:
        await log(f"⚠️ Venda #{venda_id}: <@{user_id}> não está mais no servidor, cargo não entregue.")
    except discord.Forbidden:
        await log(f"⚠️ Venda #{venda_id}: sem permissão para dar **{role.name}**. Dê **Gerenciar Cargos** ao bot e "
                  f"coloque o cargo do bot ACIMA de {role.name} (Configurações do servidor > Cargos).")
    except discord.HTTPException as e:
        await log(f"⚠️ Venda #{venda_id}: erro ao dar o cargo: {e}")


def listar_cargos():
    g = bot.get_guild(GUILD_ID) if GUILD_ID else (bot.guilds[0] if bot.guilds else None)
    if not g:
        return []
    return [{"id": str(r.id), "name": r.name} for r in sorted(g.roles, key=lambda r: -r.position) if r.is_assignable()]


def servidor():
    return bot.get_guild(GUILD_ID) if GUILD_ID else (bot.guilds[0] if bot.guilds else None)


def listar_canais():
    g = servidor()
    if not g or not g.me:
        return []
    lista = []
    for c in g.text_channels:
        perm = c.permissions_for(g.me)
        # mostra todos os canais e avisa qual permissão falta (antes o canal sumia da lista)
        falta = [nome for ok, nome in ((perm.view_channel, "Ver Canal"),
                                       (perm.send_messages, "Enviar Mensagens"),
                                       (perm.embed_links, "Inserir Links")) if not ok]
        lista.append({"id": str(c.id), "name": c.name, "categoria": c.category.name if c.category else "",
                      "falta": ", ".join(falta)})
    return lista


def listar_categorias():
    g = bot.get_guild(GUILD_ID) if GUILD_ID else (bot.guilds[0] if bot.guilds else None)
    return [{"id": str(c.id), "name": c.name} for c in g.categories] if g else []


@bot.tree.command(name="config_categoria", description="Define a categoria onde os carrinhos são criados")
@so_dono()
async def config_categoria(i: discord.Interaction, categoria: discord.CategoryChannel):
    set_config("categoria_id", str(categoria.id))
    await i.response.send_message(f"✅ Carrinhos serão criados na categoria **{categoria.name}**.", ephemeral=True)


try:
    bot.run(TOKEN)
except discord.LoginFailure:
    raise SystemExit("ERRO: DISCORD_TOKEN invalido. Gere outro em Developer Portal > Bot > Reset Token e atualize no Render.")
except discord.PrivilegedIntentsRequired:
    raise SystemExit("ERRO: intents privilegiadas exigidas no Developer Portal.")
