# Loja Bot v2 (Discord + PIX Mercado Pago + Painel Web)

## Novidades
- **Categorias**, **carrinho** (vários itens), **cupom dentro do carrinho** (botão 🎟️ antes de pagar), **PIX** com QR + copia e cola
- **Painel por produto** no Discord: imagem, descrição, preço, estoque (atualiza sozinho) + botões Adicionar / Ver demonstração / Carrinho
- **Painel por categoria**: menu de seleção com os produtos
- **Chaves/tokens**: adicione pelo site (aba do produto) ou `/chave_add`. Estoque = chaves livres; cada compra entrega as chaves por DM
- **Produto demonstração**: Produtos → "🧪 Criar produto demonstração" (com preview do painel dentro do editor)
- Tudo gerenciado pelo site: produtos, imagens (upload), categorias, cupons, chaves, pedidos, postar painéis

## Setup (igual ao anterior)
Variáveis: veja `.env.example`. No Render use Disk em /data (DATA_DIR=/data). Banco novo: `loja2.db` (não mistura com o antigo).
Webhook MP: configure `BASE_URL/webhook/mp` (também há conferência automática a cada 30s).

## Comandos (só dono)
/painel /painel_categoria /chave_add /estoque /vendas /entregar

## v3 (Vértice Store)
- `npm install` (nova dependência: qrcode). Banco migra sozinho; dados antigos vão para a loja 1 "Vértice Store".
- Multi-loja: aba "Loja & DMs" + seletor no topo. Cada loja: guild_id, token MP próprio (webhook `/webhook/mp/<id da loja>`), status/licença, taxa.
- Fallback de DM fechada: canal privado (bot precisa de "Gerenciar Canais"). Cargo = aviso no canal de suporte (sem intent privilegiado).
## Acesso (v4)
- **Superadmin**: deixe o campo de servidor vazio e entre com `ADMIN_PASSWORD`.
- **Dono da loja**: "Sou dono de uma loja" → `guild_id` + senha da loja (definida pelo superadmin em Admin Master → Editar loja). Vê e edita só a própria loja (não altera licença, servidor nem senha).
- Estrutura: `index.js, db.js, restore.js, package.json` na raiz; `public/` com `index.html, brand.css, app.js`. Apague `public/app2.js` antigo.
- Node 22 (`.node-version`, `NODE_VERSION=22.14.0`). Sem Disk: use `BACKUP_CHANNEL_ID` (backup no Discord).
