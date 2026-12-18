import { DatabaseSync } from 'node:sqlite';

// Depois de 12 horas sem mensagens, a conversa recomeça do zero com a IA.
export const JANELA_CONVERSA_MS = 12 * 60 * 60 * 1000;

export function abrirDados(caminho) {
  const db = new DatabaseSync(caminho);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS conversas (
      telefone TEXT PRIMARY KEY,
      nome TEXT,
      modo TEXT NOT NULL DEFAULT 'ia',      -- 'ia' responde sozinha; 'equipe' = IA pausada
      aviso TEXT,                           -- o que a equipe precisa ver; some ao devolver para a IA
      atualizada_em INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mensagens (
      id INTEGER PRIMARY KEY,
      telefone TEXT NOT NULL,
      autor TEXT NOT NULL,                  -- 'cliente', 'ia' ou 'atendente'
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
    recomecar: db.prepare("UPDATE conversas SET modo = 'ia', aviso = NULL WHERE telefone = ?"),
    avisar: db.prepare('UPDATE conversas SET aviso = ? WHERE telefone = ?'),
    pausar: db.prepare("UPDATE conversas SET modo = 'equipe' WHERE telefone = ?"),
    historico: db.prepare(
      `SELECT autor, texto, criada_em FROM (
         SELECT * FROM mensagens WHERE telefone = ? AND criada_em >= ? ORDER BY id DESC LIMIT ?
       ) ORDER BY id`,
    ),
    listar: db.prepare(
      `SELECT c.*, (SELECT texto FROM mensagens m WHERE m.telefone = c.telefone ORDER BY id DESC LIMIT 1) AS ultima
       FROM conversas c ORDER BY (c.aviso IS NOT NULL) DESC, c.atualizada_em DESC LIMIT 200`,
    ),
  };

  return {
    conversa: (telefone) => sql.conversa.get(telefone),

    // Grava a mensagem do cliente. Devolve false se o WhatsApp reenviou uma mensagem já gravada.
    receberDoCliente({ telefone, nome, texto, waId, quando = Date.now() }) {
      const antes = sql.conversa.get(telefone);
      sql.criarConversa.run(telefone, nome ?? null, quando);
      if (antes && quando - antes.atualizada_em > JANELA_CONVERSA_MS) sql.recomecar.run(telefone);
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

    chamarEquipe(telefone, aviso, pausarIa) {
      sql.avisar.run(aviso, telefone);
      if (pausarIa) sql.pausar.run(telefone);
    },
    pausarIa: (telefone) => sql.pausar.run(telefone),
    devolverParaIa: (telefone) => sql.recomecar.run(telefone),

    listarConversas: () => sql.listar.all(),
    mensagens: (telefone) => sql.historico.all(telefone, 0, 300),
  };
}
