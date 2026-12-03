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
