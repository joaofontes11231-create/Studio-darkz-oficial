# Loja Bot (Discord + Mercado Pago PIX + Painel Web)

## 1. Discord
- discord.com/developers → New Application → Bot → copie o TOKEN → CLIENT_ID = Application ID
- Convide o bot com escopos `bot` + `applications.commands` (permissões: Send Messages, Manage Messages, Embed Links, Manage Roles se usar cargo de cliente)
- Ative o modo desenvolvedor no Discord e copie seu ID (OWNER_ID) e o ID do servidor (GUILD_ID)

## 2. Mercado Pago
- mercadopago.com.br/developers → Suas integrações → Credenciais de produção → copie o Access Token (MP_ACCESS_TOKEN)

## 3. Render
- Suba esta pasta no GitHub → Render → New Web Service (ou Blueprint com render.yaml)
- Preencha as variáveis do `.env.example`. BASE_URL = URL que o Render te der
- IMPORTANTE: banco SQLite precisa de Disk (plano pago, mountPath /data, DATA_DIR=/data). Sem disco, os dados somem a cada deploy.
- No plano free o serviço dorme: o bot cai. Use plano pago ou um ping (UptimeRobot) em /health.

## Uso
- Painel web: BASE_URL → senha ADMIN_PASSWORD
- Comandos (só o dono): /produto_add /produtos /produto_del /cupom_add /cupons /cupom_del /painel /vendas /clientes /entregar /limpar
- Fluxo: cliente escolhe produto no /painel → Pagar PIX (ou cupom) → QR → webhook aprova → entrega por DM.
