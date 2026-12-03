# Bot de Vendas Discord + Painel Web (Mercado Pago PIX)

## Novidades
- Cada compra abre um **carrinho** (canal privado) numa categoria configurável (site ou `/config_categoria`).
- **1 cupom por pedido**.
- Produto pode permitir **várias unidades** (+/−): "Produto 1x", "Produto 2x"... (configurável no site, por produto).
- Site com visão geral, vendas, produtos, cupons e configurações.

## Deploy no Render
1. Suba esta pasta num repositório privado do GitHub.
2. Render > New > Blueprint (usa o `render.yaml`) ou Web Service com Start Command `python bot.py`.
3. Preencha as variáveis (veja `.env.example`). O plano precisa ser **Starter** (o gratuito dorme e o bot cai) com **disco** em `/data`, senão o banco some a cada deploy.
4. Acesse a URL do serviço, entre com `DASH_PASSWORD`.

## Discord
Convide o bot com os scopes `bot` e `applications.commands` e as permissões: Gerenciar Canais, Gerenciar Mensagens, Enviar Mensagens, Inserir Links, Anexar Arquivos.
Comandos (só o dono): /painel /produto_add /produto_editar /produto_remover /produtos /cupom_criar /cupom_remover /cupons /config_categoria /vendas /entregar /limpar

## Local
pip install -r requirements.txt && cp .env.example .env && python bot.py  → http://localhost:8080
