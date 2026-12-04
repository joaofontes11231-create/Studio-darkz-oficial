import os
import sqlite3
import datetime
from zoneinfo import ZoneInfo

TZ = ZoneInfo("America/Sao_Paulo")
DB_PATH = ((os.getenv("DB_PATH") or "loja.db").split() or ["loja.db"])[0]
try:
    os.makedirs(os.path.dirname(os.path.abspath(DB_PATH)), exist_ok=True)
    open(DB_PATH, "a").close()
except OSError as e:
    print(f"AVISO: nao consegui usar {DB_PATH} ({e}). Usando loja.db local: os dados serao APAGADOS a cada deploy. "
          "Crie o Disk em /data no Render.", flush=True)
    DB_PATH = "loja.db"

db = sqlite3.connect(DB_PATH, check_same_thread=False)
db.row_factory = sqlite3.Row
db.executescript(
    """
CREATE TABLE IF NOT EXISTS produtos(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL,
    preco REAL NOT NULL,
    custo REAL DEFAULT 0,
    descricao TEXT DEFAULT '',
    entrega TEXT NOT NULL,
    ativo INTEGER DEFAULT 1,
    multiplo INTEGER DEFAULT 0,   -- 1 = cliente pode comprar varias unidades (+/-)
    max_qtd INTEGER DEFAULT 10,
    cargo_id INTEGER DEFAULT 0,    -- cargo dado ao comprador (0 = nenhum)
    imagem TEXT DEFAULT '',        -- URL da imagem do produto
    demo TEXT DEFAULT ''           -- link do botão Demonstração
);
CREATE TABLE IF NOT EXISTS vendas(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    payment_id TEXT UNIQUE,
    user_id INTEGER,
    produto_id INTEGER,
    produto_nome TEXT DEFAULT '',
    qtd INTEGER DEFAULT 1,
    valor REAL,
    custo REAL DEFAULT 0,
    taxa REAL DEFAULT 0,
    cupom TEXT,
    desconto REAL DEFAULT 0,
    status TEXT DEFAULT 'pendente',
    criado_em TEXT
);
CREATE TABLE IF NOT EXISTS cupons(
    codigo TEXT PRIMARY KEY,
    tipo TEXT NOT NULL,          -- 'percent' ou 'fixo'
    valor REAL NOT NULL,
    usos_max INTEGER DEFAULT 0,  -- 0 = ilimitado
    usos INTEGER DEFAULT 0,
    ativo INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS carrinhos(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id INTEGER,
    user_id INTEGER,
    produto_id INTEGER,
    qtd INTEGER DEFAULT 1,
    cupom TEXT,
    venda_id INTEGER,
    status TEXT DEFAULT 'aberto',   -- aberto | pagando | fechado
    criado_em TEXT
);
CREATE TABLE IF NOT EXISTS config(
    chave TEXT PRIMARY KEY,
    valor TEXT
);
"""
)


def _add_col(table, col, ddl):
    cols = [r["name"] for r in db.execute(f"PRAGMA table_info({table})")]
    if col not in cols:
        db.execute(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}")


# migração para quem já tinha a versão anterior do bot
_add_col("produtos", "custo", "REAL DEFAULT 0")
_add_col("produtos", "multiplo", "INTEGER DEFAULT 0")
_add_col("produtos", "max_qtd", "INTEGER DEFAULT 10")
_add_col("produtos", "cargo_id", "INTEGER DEFAULT 0")
_add_col("produtos", "imagem", "TEXT DEFAULT ''")
_add_col("produtos", "demo", "TEXT DEFAULT ''")
_add_col("vendas", "qtd", "INTEGER DEFAULT 1")
for c, d in [("produto_nome", "TEXT DEFAULT ''"), ("custo", "REAL DEFAULT 0"),
             ("taxa", "REAL DEFAULT 0"), ("cupom", "TEXT"), ("desconto", "REAL DEFAULT 0")]:
    _add_col("vendas", c, d)
db.commit()

PAGO = "('entregue','pago')"


def brl(v: float) -> str:
    return "R$ " + f"{v:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")


def agora() -> str:
    return datetime.datetime.now(TZ).strftime("%Y-%m-%d %H:%M:%S")


def inicio_dia(dias_atras: int = 0) -> str:
    d = datetime.datetime.now(TZ).date() - datetime.timedelta(days=dias_atras)
    return d.strftime("%Y-%m-%d 00:00:00")


# ----------------------------------------------------------------- cupons
def validar_cupom(codigo):
    c = db.execute("SELECT * FROM cupons WHERE codigo=?", (str(codigo).strip().upper(),)).fetchone()
    if not c or not c["ativo"]:
        return None, "Cupom inválido."
    if c["usos_max"] and c["usos"] >= c["usos_max"]:
        return None, "Cupom esgotado."
    return c, None


def aplicar_cupom(preco: float, cupom):
    """Retorna (preço_final, desconto)."""
    if not cupom:
        return round(preco, 2), 0.0
    d = preco * cupom["valor"] / 100 if cupom["tipo"] == "percent" else cupom["valor"]
    d = min(round(d, 2), preco)
    return round(preco - d, 2), d


# --------------------------------------------------------------- relatórios
def resumo(desde: str = "") -> dict:
    r = db.execute(
        f"""SELECT COUNT(*) n, COALESCE(SUM(valor),0) receita, COALESCE(SUM(custo),0) custo,
                   COALESCE(SUM(taxa),0) taxa, COALESCE(SUM(desconto),0) descontos
            FROM vendas WHERE status IN {PAGO} AND criado_em >= ?""",
        (desde,),
    ).fetchone()
    d = {k: (round(r[k], 2) if k != "n" else r[k]) for k in r.keys()}
    d["lucro"] = round(d["receita"] - d["custo"] - d["taxa"], 2)
    d["ticket"] = round(d["receita"] / d["n"], 2) if d["n"] else 0
    return d


# ------------------------------------------------------------------ config
def get_config(chave: str, padrao: str = "") -> str:
    r = db.execute("SELECT valor FROM config WHERE chave=?", (chave,)).fetchone()
    return r["valor"] if r and r["valor"] is not None else padrao


def set_config(chave: str, valor: str):
    db.execute("INSERT INTO config(chave,valor) VALUES(?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor",
               (chave, valor))
    db.commit()
