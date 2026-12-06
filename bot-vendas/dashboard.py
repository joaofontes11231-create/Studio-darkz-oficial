import os
import re
import time
import hmac
import hashlib
import sqlite3
import datetime

from aiohttp import web

from db import db, TZ, PAGO, resumo, inicio_dia, get_config, set_config

_get_categorias = lambda: []
_get_cargos = lambda: []
_get_canais = lambda: []
_enviar = None
URL_RE = re.compile(r"^https?://\S{3,490}$")

PASSWORD = (os.getenv("DASH_PASSWORD") or "").strip()
SECRET = (os.getenv("DASH_SECRET") or PASSWORD).encode()
STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
_tentativas = {}  # ip -> (contagem, inicio)


def token() -> str:
    return hmac.new(SECRET, b"dash-ok", hashlib.sha256).hexdigest()


def err(msg, status=400):
    return web.json_response({"error": msg}, status=status)


async def body(request):
    try:
        d = await request.json()
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


@web.middleware
async def auth_mw(request, handler):
    p = request.path
    if p.startswith("/api/") and p != "/api/login":
        ok = bool(PASSWORD) and hmac.compare_digest(request.cookies.get("sess", ""), token())
        if not ok:
            return err("unauthorized", 401)
    return await handler(request)


# ------------------------------------------------------------------ páginas
async def index(request):
    return web.FileResponse(os.path.join(STATIC, "index.html"))


async def health(request):
    return web.Response(text="ok")


async def login(request):
    if not PASSWORD:
        return err("Defina DASH_PASSWORD nas variáveis de ambiente.", 503)
    ip = request.headers.get("X-Forwarded-For", request.remote or "?").split(",")[0].strip()
    n, t0 = _tentativas.get(ip, (0, time.time()))
    if time.time() - t0 > 300:
        n, t0 = 0, time.time()
    if n >= 5:
        return err("Muitas tentativas. Aguarde alguns minutos.", 429)
    d = await body(request)
    if not hmac.compare_digest(str(d.get("password", "")), PASSWORD):
        _tentativas[ip] = (n + 1, t0)
        return err("Senha incorreta.", 401)
    _tentativas.pop(ip, None)
    resp = web.json_response({"ok": True})
    resp.set_cookie(
        "sess", token(), httponly=True, samesite="Strict", max_age=7 * 86400,
        secure=request.headers.get("X-Forwarded-Proto") == "https",
    )
    return resp


async def logout(request):
    resp = web.json_response({"ok": True})
    resp.del_cookie("sess")
    return resp


# -------------------------------------------------------------------- stats
async def stats(request):
    periodos = {
        "hoje": resumo(inicio_dia(0)),
        "7d": resumo(inicio_dia(6)),
        "30d": resumo(inicio_dia(29)),
        "tudo": resumo(""),
    }
    rows = db.execute(
        f"""SELECT substr(criado_em,1,10) d, SUM(valor) r, SUM(valor-custo-taxa) l
            FROM vendas WHERE status IN {PAGO} AND criado_em >= ? GROUP BY d""",
        (inicio_dia(29),),
    ).fetchall()
    mapa = {r["d"]: (r["r"], r["l"]) for r in rows}
    hoje = datetime.datetime.now(TZ).date()
    serie = []
    for i in range(29, -1, -1):
        dia = (hoje - datetime.timedelta(days=i)).strftime("%Y-%m-%d")
        r, l = mapa.get(dia, (0, 0))
        serie.append({"d": dia[8:10] + "/" + dia[5:7],
                      "receita": round(r, 2), "lucro": round(l, 2)})
    top = db.execute(
        f"""SELECT produto_nome nome, SUM(qtd) n, SUM(valor) receita, SUM(valor-custo-taxa) lucro
            FROM vendas WHERE status IN {PAGO} GROUP BY produto_nome ORDER BY receita DESC LIMIT 5"""
    ).fetchall()
    cupons_top = db.execute(
        f"""SELECT cupom, COUNT(*) n, SUM(desconto) desconto
            FROM vendas WHERE status IN {PAGO} AND cupom IS NOT NULL GROUP BY cupom ORDER BY n DESC LIMIT 5"""
    ).fetchall()
    pend = db.execute("SELECT COUNT(*) c FROM vendas WHERE status='pendente'").fetchone()["c"]
    carrinhos = db.execute("SELECT COUNT(*) c FROM carrinhos WHERE status IN ('aberto','pagando')").fetchone()["c"]
    return web.json_response({
        "periodos": periodos, "serie": serie, "pendentes": pend, "carrinhos": carrinhos,
        "top": [dict(r) for r in top], "cupons_top": [dict(r) for r in cupons_top],
    })


async def vendas(request):
    rows = db.execute(
        """SELECT id, criado_em, produto_nome, qtd, user_id, cupom, desconto, valor, custo, taxa, status
           FROM vendas ORDER BY id DESC LIMIT 200"""
    ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["user_id"] = str(d["user_id"])  # evita perda de precisão no JS
        d["lucro"] = round(d["valor"] - d["custo"] - d["taxa"], 2)
        out.append(d)
    return web.json_response(out)


# ----------------------------------------------------------------- produtos
async def produtos_list(request):
    rows = db.execute("SELECT * FROM produtos ORDER BY id").fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["cargo_id"] = str(d["cargo_id"]) if d.get("cargo_id") else ""
        s = db.execute(
            f"SELECT COALESCE(SUM(qtd),0) n, COALESCE(SUM(valor),0) rec FROM vendas WHERE produto_id=? AND status IN {PAGO}",
            (r["id"],),
        ).fetchone()
        d["vendidos"], d["receita"] = s["n"], round(s["rec"], 2)
        out.append(d)
    return web.json_response(out)


async def produtos_add(request):
    d = await body(request)
    try:
        nome = str(d["nome"]).strip()
        entrega = str(d["entrega"]).strip()
        preco = float(d["preco"])
        custo = float(d.get("custo") or 0)
        multiplo = int(bool(d.get("multiplo")))
        max_qtd = int(d.get("max_qtd") or 10)
        cargo_id = int(d.get("cargo_id") or 0)
        imagem = str(d.get("imagem") or "").strip()
        demo = str(d.get("demo") or "").strip()
    except (KeyError, ValueError, TypeError):
        return err("Dados inválidos.")
    if not nome or not entrega or preco <= 0 or custo < 0 or not 1 <= max_qtd <= 100:
        return err("Preencha nome, entrega e um preço maior que zero (máx. de unidades: 1 a 100).")
    if imagem and not URL_RE.match(imagem):
        return err("URL da imagem inválida (precisa começar com http:// ou https://).")
    if demo and not URL_RE.match(demo):
        return err("Link de demonstração inválido (precisa começar com http:// ou https://).")
    cur = db.execute(
        "INSERT INTO produtos(nome,preco,custo,descricao,entrega,multiplo,max_qtd,cargo_id,imagem,demo) VALUES(?,?,?,?,?,?,?,?,?,?)",
        (nome, preco, custo, str(d.get("descricao") or "").strip(), entrega, multiplo, max_qtd, cargo_id, imagem, demo),
    )
    db.commit()
    return web.json_response({"id": cur.lastrowid})


async def produtos_edit(request):
    pid = int(request.match_info["id"])
    d = await body(request)
    conv = {"nome": str, "descricao": str, "entrega": str, "preco": float, "custo": float,
            "ativo": lambda x: int(bool(x)), "multiplo": lambda x: int(bool(x)), "max_qtd": int, "cargo_id": lambda x: int(x or 0),
            "imagem": lambda x: str(x or "").strip(), "demo": lambda x: str(x or "").strip()}
    campos = {}
    try:
        for k, f in conv.items():
            if k in d and d[k] is not None:
                campos[k] = f(d[k])
    except (ValueError, TypeError):
        return err("Dados inválidos.")
    if "preco" in campos and campos["preco"] <= 0:
        return err("Preço inválido.")
    if "max_qtd" in campos and not 1 <= campos["max_qtd"] <= 100:
        return err("Máximo de unidades: 1 a 100.")
    if campos.get("imagem") and not URL_RE.match(campos["imagem"]):
        return err("URL da imagem inválida (precisa começar com http:// ou https://).")
    if campos.get("demo") and not URL_RE.match(campos["demo"]):
        return err("Link de demonstração inválido (precisa começar com http:// ou https://).")
    if not campos:
        return err("Nada para alterar.")
    sets = ", ".join(f"{k}=?" for k in campos)
    db.execute(f"UPDATE produtos SET {sets} WHERE id=?", (*campos.values(), pid))
    db.commit()
    return web.json_response({"ok": True})


async def produtos_del(request):
    db.execute("DELETE FROM produtos WHERE id=?", (int(request.match_info["id"]),))
    db.commit()
    return web.json_response({"ok": True})


# ------------------------------------------------------------------ cupons
async def cupons_list(request):
    rows = db.execute(
        f"""SELECT c.*, COALESCE((SELECT SUM(desconto) FROM vendas v WHERE v.cupom=c.codigo AND v.status IN {PAGO}),0) desconto_total
            FROM cupons c ORDER BY c.codigo"""
    ).fetchall()
    return web.json_response([dict(r) for r in rows])


async def cupons_add(request):
    d = await body(request)
    codigo = str(d.get("codigo", "")).strip().upper()
    tipo = d.get("tipo")
    try:
        valor = float(d.get("valor"))
        usos_max = int(d.get("usos_max") or 0)
    except (ValueError, TypeError):
        return err("Dados inválidos.")
    if not re.fullmatch(r"[A-Z0-9_-]{2,30}", codigo):
        return err("Código: 2-30 caracteres (letras, números, - ou _).")
    if tipo not in ("percent", "fixo") or valor <= 0 or usos_max < 0:
        return err("Dados inválidos.")
    if tipo == "percent" and valor > 100:
        return err("Percentual máximo é 100.")
    try:
        db.execute("INSERT INTO cupons(codigo,tipo,valor,usos_max) VALUES(?,?,?,?)",
                   (codigo, tipo, valor, usos_max))
        db.commit()
    except sqlite3.IntegrityError:
        return err("Esse cupom já existe.")
    return web.json_response({"ok": True})


async def cupons_toggle(request):
    d = await body(request)
    db.execute("UPDATE cupons SET ativo=? WHERE codigo=?",
               (int(bool(d.get("ativo"))), request.match_info["codigo"].upper()))
    db.commit()
    return web.json_response({"ok": True})


async def cupons_del(request):
    db.execute("DELETE FROM cupons WHERE codigo=?", (request.match_info["codigo"].upper(),))
    db.commit()
    return web.json_response({"ok": True})


# ------------------------------------------------------------------ config
async def config_get(request):
    return web.json_response({"categoria_id": get_config("categoria_id", ""), "categorias": _get_categorias()})


async def config_put(request):
    d = await body(request)
    cid = str(d.get("categoria_id") or "").strip()
    if cid and not cid.isdigit():
        return err("ID de categoria inválido.")
    set_config("categoria_id", cid)
    return web.json_response({"ok": True})


async def canais_list(request):
    return web.json_response(_get_canais())


async def enviar(request):
    d = await body(request)
    canal_id = str(d.get("canal_id") or "")
    modo = d.get("modo")
    titulo = str(d.get("titulo") or "").strip()[:256]
    texto = str(d.get("texto") or "").strip()[:2000]
    imagem = str(d.get("imagem") or "").strip()
    if not canal_id.isdigit():
        return err("Escolha o canal.")
    if modo not in ("painel", "produtos"):
        return err("Modo inválido.")
    if imagem and not URL_RE.match(imagem):
        return err("URL da imagem inválida (precisa começar com http:// ou https://).")
    try:
        ids = [int(x) for x in (d.get("produtos") or [])]
    except (ValueError, TypeError):
        return err("Produtos inválidos.")
    if _enviar is None:
        return err("O bot ainda está conectando. Tente de novo em instantes.", 503)
    try:
        n = await _enviar(int(canal_id), modo, titulo, texto, imagem, ids)
    except ValueError as e:
        return err(str(e))
    return web.json_response({"ok": True, "enviados": n})


async def cargos_list(request):
    return web.json_response(_get_cargos())


def make_app(get_categorias=None, get_cargos=None, get_canais=None, enviar_cb=None) -> web.Application:
    global _get_categorias, _get_cargos, _get_canais, _enviar
    if get_canais:
        _get_canais = get_canais
    if enviar_cb:
        _enviar = enviar_cb
    if get_categorias:
        _get_categorias = get_categorias
    if get_cargos:
        _get_cargos = get_cargos
    app = web.Application(middlewares=[auth_mw])
    app.add_routes([
        web.get("/", index),
        web.get("/health", health),
        web.post("/api/login", login),
        web.post("/api/logout", logout),
        web.get("/api/stats", stats),
        web.get("/api/vendas", vendas),
        web.get("/api/produtos", produtos_list),
        web.post("/api/produtos", produtos_add),
        web.put("/api/produtos/{id:\\d+}", produtos_edit),
        web.delete("/api/produtos/{id:\\d+}", produtos_del),
        web.get("/api/cupons", cupons_list),
        web.post("/api/cupons", cupons_add),
        web.put("/api/cupons/{codigo}", cupons_toggle),
        web.delete("/api/cupons/{codigo}", cupons_del),
        web.get("/api/cargos", cargos_list),
        web.get("/api/canais", canais_list),
        web.post("/api/enviar", enviar),
        web.get("/api/config", config_get),
        web.put("/api/config", config_put),
    ])
    return app
