const fs = require('fs');
let dir = process.env.DATA_DIR || './data';
try { fs.mkdirSync(dir, { recursive: true }); fs.accessSync(dir, fs.constants.W_OK); } catch { dir = './data'; fs.mkdirSync(dir, { recursive: true }); }
const file = dir + '/loja2.db', flag = dir + '/.restore-failed';
try { fs.rmSync(flag, { force: true }); } catch {}
(async () => {
  const ch = process.env.BACKUP_CHANNEL_ID, tok = process.env.DISCORD_TOKEN;
  if (!ch || !tok) return console.log('Backup desativado (sem BACKUP_CHANNEL_ID).');
  if (fs.existsSync(file)) return console.log('Banco local já existe.');
  try {
    const r = await fetch(`https://discord.com/api/v10/channels/${ch}/messages?limit=50`, { headers: { Authorization: 'Bot ' + tok } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const att = (await r.json()).flatMap(m => m.attachments || []).find(a => a.filename === 'loja2.db');
    if (!att) return console.log('Nenhum backup encontrado (primeira execução).');
    const f = await fetch(att.url); if (!f.ok) throw new Error('download HTTP ' + f.status);
    fs.writeFileSync(file, Buffer.from(await f.arrayBuffer())); console.log('Banco restaurado do backup.');
  } catch (e) { console.error('Restore falhou:', e.message, '— site sobe normalmente, mas o upload de backup fica bloqueado para não sobrescrever o backup com um banco vazio.'); try { fs.writeFileSync(flag, String(Date.now())); } catch {} }
})();