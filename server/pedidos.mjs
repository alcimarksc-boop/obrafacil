// Demonstração acadêmica: sem alteração de esquema e sem agendamento real.
import pg from 'pg';
const { Pool } = pg;
let pool;
const catalogo = new Map([
  ['Reboco de parede', [3, 'Pedreiro']],
  ['Pintura', [4, 'Pintor']],
  ['Troca de lâmpada', [1, 'Eletricista']],
  ['Troca de tomada', [1, 'Eletricista']],
  ['Troca de torneira', [2, 'Encanador']],
  ['Montagem de móveis', [5, 'Marceneiro']],
]);
const responder = (res, status, dados) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(dados));
};
const campo = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= max ? v.trim() : null;
// Limite simples por instância, sem senha para o usuário.
let janela = 0, tentativas = 0;
export async function registrarPedido(req, res) {
  if (req.method !== 'POST') return responder(res, 405, { erro: 'Use POST.' });
  if (!process.env.DATABASE_URL)
    return responder(res, 503, { erro: 'Banco de dados ainda não configurado.' });
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || ''))
    return responder(res, 415, { erro: 'Envie JSON.' });
  const agora = Date.now();
  if (agora - janela >= 60000) { janela = agora; tentativas = 0; }
  if (++tentativas > 30) return responder(res, 429, { erro: 'Muitas solicitações. Tente novamente em um minuto.' });
  let p;
  try {
    let corpo = '';
    for await (const parte of req) {
      corpo += parte;
      if (Buffer.byteLength(corpo) > 16000) return responder(res, 413, { erro: 'Solicitação muito longa.' });
    }
    p = JSON.parse(corpo);
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error();
  } catch { return responder(res, 400, { erro: 'Solicitação inválida.' }); }
  const nome = campo(p.nome, 100), endereco = campo(p.endereco, 500);
  const descricao = campo(p.descricao, 2000), preferencia = campo(p.preferencia, 100);
  const servico = catalogo.get(p.servico);
  let telefone = typeof p.whatsapp === 'string' ? p.whatsapp.replace(/\D/g, '') : '';
  if (/^55\d{10,11}$/.test(telefone)) telefone = telefone.slice(2);
  const data = campo(p.data, 10), hora = campo(p.hora, 5);
  if (!servico) return responder(res, 400, { erro: 'Escolha um serviço do catálogo atual. Outros serviços ainda não estão cadastrados no banco.' });
  const dataValida = data && /^\d{4}-\d{2}-\d{2}$/.test(data) && !Number.isNaN(Date.parse(data)) && new Date(data).toISOString().slice(0, 10) === data;
  if (!nome || !endereco || !descricao || !['Sem preferência', 'Mulher', 'Homem'].includes(preferencia) || !/^\d{10,11}$/.test(telefone) ||
      !dataValida || !hora || !/^(?:(?:0[89]|1[0-7]):[0-5]\d|18:00)$/.test(hora))
    return responder(res, 400, { erro: 'Confira os dados, a data e o horário.' });
  let db;
  try {
    if (!pool) {
      pool = new Pool({ connectionString: process.env.DATABASE_URL, enableChannelBinding: true, max: 3, connectionTimeoutMillis: 15000 });
      pool.on('error', () => console.error('Conexão ociosa com o PostgreSQL interrompida.'));
    }
    db = await pool.connect();
    await db.query('BEGIN');
    const [id, categoria] = servico;
    const atual = await db.query('SELECT id_servico FROM servico WHERE id_servico = $1 AND nome = $2', [id, categoria]);
    if (!atual.rowCount) throw new Error('Catálogo diferente do esperado.');
    const existente = await db.query('SELECT c.id_cliente FROM cliente c JOIN telefone_cliente t ON t.id_cliente = c.id_cliente WHERE c.nome = $1 AND t.telefone = $2 ORDER BY c.id_cliente LIMIT 1', [nome, telefone]);
    let idCliente;
    if (existente.rowCount) idCliente = existente.rows[0].id_cliente;
    else {
      const cliente = await db.query('INSERT INTO cliente (nome) VALUES ($1) RETURNING id_cliente', [nome]);
      idCliente = cliente.rows[0].id_cliente;
      await db.query('INSERT INTO telefone_cliente (id_cliente, telefone) VALUES ($1, $2)', [idCliente, telefone]);
    }
    const pedido = await db.query("INSERT INTO pedido (data_desejada, horario_desejado, preferencia, descricao, data_registro, id_cliente) VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP AT TIME ZONE 'America/Fortaleza', $5) RETURNING id_pedido", [data, hora, preferencia, p.servico + ': ' + descricao, idCliente]);
    const idPedido = pedido.rows[0].id_pedido;
    await db.query('INSERT INTO pedido_servico (id_pedido, id_servico, id_profissional, endereco) VALUES ($1, $2, $3, $4)', [idPedido, id, id, endereco]);
    await db.query('COMMIT');
    return responder(res, 201, { id_pedido: idPedido });
  } catch (erro) {
    if (db) try { await db.query('ROLLBACK'); } catch {}
    console.error('Falha ao registrar pedido acadêmico:', erro.code || 'erro de banco');
    return responder(res, 500, { erro: 'Não foi possível gravar o pedido. Confira conexão e catálogo.' });
  } finally { if (db) db.release(); }
}
