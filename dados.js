import { DatabaseSync } from 'node:sqlite';

// Mensagens das últimas 12 horas contam como a conversa atual.
export const JANELA_CONVERSA_MS = 12 * 60 * 60 * 1000;

export function abrirDados(caminho) {
  const db = new DatabaseSync(caminho);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS conversas (
      telefone TEXT PRIMARY KEY,
      nome TEXT,
      atualizada_em INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mensagens (
      id INTEGER PRIMARY KEY,
      telefone TEXT NOT NULL,
      autor TEXT NOT NULL,                  -- 'cliente', 'atendente' ou 'automatica'
      texto TEXT NOT NULL,
      wa_id TEXT UNIQUE,                    -- id do WhatsApp, evita gravar a mesma mensagem duas vezes
      criada_em INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mensagens_por_conversa ON mensagens (telefone, criada_em);
  `);

  const sql = {
    conversa: db.prepare('SELECT * FROM conversas WHERE telefone = ?'),
    criarConversa: db.prepare(
      `INSERT INTO conversas (telefone, nome, atualizada_em) VALUES (?, ?, ?)
       ON CONFLICT (telefone) DO UPDATE SET nome = COALESCE(excluded.nome, nome)`,
    ),
    tocar: db.prepare('UPDATE conversas SET atualizada_em = ? WHERE telefone = ?'),
    inserir: db.prepare(
      'INSERT OR IGNORE INTO mensagens (telefone, autor, texto, wa_id, criada_em) VALUES (?, ?, ?, ?, ?)',
    ),
    historico: db.prepare(
      `SELECT autor, texto, criada_em FROM (
         SELECT * FROM mensagens WHERE telefone = ? AND criada_em >= ? ORDER BY id DESC LIMIT ?
       ) ORDER BY id`,
    ),
    // Conversas em que a última mensagem é do cliente vêm primeiro: ele está esperando resposta.
    listar: db.prepare(
      `SELECT c.*, u.texto AS ultima, u.autor = 'cliente' AS aguardando
       FROM conversas c
       LEFT JOIN mensagens u ON u.id = (SELECT MAX(id) FROM mensagens WHERE telefone = c.telefone)
       ORDER BY aguardando DESC, c.atualizada_em DESC LIMIT 200`,
    ),
  };

  return {
    conversa: (telefone) => sql.conversa.get(telefone),

    // Grava a mensagem do cliente. Devolve false se o WhatsApp reenviou uma mensagem já gravada.
    receberDoCliente({ telefone, nome, texto, waId, quando = Date.now() }) {
      sql.criarConversa.run(telefone, nome ?? null, quando);
      const { changes } = sql.inserir.run(telefone, 'cliente', texto, waId ?? null, quando);
      if (changes) sql.tocar.run(quando, telefone);
      return changes > 0;
    },

    salvarMensagem(telefone, autor, texto, quando = Date.now()) {
      sql.inserir.run(telefone, autor, texto, null, quando);
      sql.tocar.run(quando, telefone);
    },

    historico: (telefone, desde = Date.now() - JANELA_CONVERSA_MS, limite = 60) =>
      sql.historico.all(telefone, desde, limite),

    listarConversas: () => sql.listar.all(),
    mensagens: (telefone) => sql.historico.all(telefone, 0, 300),
  };
}
