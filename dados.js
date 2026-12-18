import { DatabaseSync } from 'node:sqlite';

// Mensagens das últimas 12 horas contam como a conversa atual.
export const JANELA_CONVERSA_MS = 12 * 60 * 60 * 1000;

// O que o cliente escreveu desde a última mensagem da loja: é a pergunta que está sendo respondida.
export function perguntaDoCliente(historico) {
  const fim = historico.findLastIndex((m) => m.autor !== 'cliente');
  return historico.slice(fim + 1).map((m) => m.texto).filter(Boolean).join('\n');
}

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
      tipo TEXT NOT NULL DEFAULT 'texto',   -- 'texto', 'imagem', 'audio', 'video', 'documento', 'figurinha' ou 'localizacao'
      texto TEXT NOT NULL,                  -- a mensagem, ou a legenda da mídia
      anexo TEXT,                           -- id da mídia na Meta, ou "latitude,longitude"
      wa_id TEXT UNIQUE,                    -- id do WhatsApp, evita gravar a mesma mensagem duas vezes
      criada_em INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mensagens_por_conversa ON mensagens (telefone, criada_em);
    CREATE TABLE IF NOT EXISTS midias (
      id TEXT PRIMARY KEY,
      mime TEXT NOT NULL,
      dados BLOB NOT NULL
    );
    -- Megabrain: cada resposta da equipe, com a pergunta do cliente, para a IA aprender a responder igual.
    CREATE VIRTUAL TABLE IF NOT EXISTS megabrain USING fts5(pergunta, resposta, criada_em UNINDEXED);
  `);

  const sql = {
    conversa: db.prepare('SELECT * FROM conversas WHERE telefone = ?'),
    criarConversa: db.prepare(
      `INSERT INTO conversas (telefone, nome, atualizada_em) VALUES (?, ?, ?)
       ON CONFLICT (telefone) DO UPDATE SET nome = COALESCE(excluded.nome, nome)`,
    ),
    tocar: db.prepare('UPDATE conversas SET atualizada_em = ? WHERE telefone = ?'),
    inserir: db.prepare(
      'INSERT OR IGNORE INTO mensagens (telefone, autor, tipo, texto, anexo, wa_id, criada_em) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ),
    historico: db.prepare(
      `SELECT id, autor, tipo, texto, anexo, criada_em FROM (
         SELECT * FROM mensagens WHERE telefone = ? AND criada_em >= ? ORDER BY id DESC LIMIT ?
       ) ORDER BY id`,
    ),
    // Conversas em que a última mensagem é do cliente vêm primeiro: ele está esperando resposta.
    listar: db.prepare(
      `SELECT c.*, u.texto AS ultima, u.tipo AS ultima_tipo, u.autor = 'cliente' AS aguardando
       FROM conversas c
       LEFT JOIN mensagens u ON u.id = (SELECT MAX(id) FROM mensagens WHERE telefone = c.telefone)
       ORDER BY aguardando DESC, c.atualizada_em DESC LIMIT 200`,
    ),
    midia: db.prepare('SELECT mime, dados FROM midias WHERE id = ?'),
    salvarMidia: db.prepare('INSERT OR REPLACE INTO midias (id, mime, dados) VALUES (?, ?, ?)'),
    aprender: db.prepare('INSERT INTO megabrain (pergunta, resposta, criada_em) VALUES (?, ?, ?)'),
    buscar: db.prepare('SELECT pergunta, resposta FROM megabrain WHERE megabrain MATCH ? ORDER BY rank LIMIT 30'),
    tamanhoMegabrain: db.prepare('SELECT count(*) AS total FROM megabrain'),
  };

  const historico = (telefone, desde = Date.now() - JANELA_CONVERSA_MS, limite = 60) => sql.historico.all(telefone, desde, limite);

  return {
    conversa: (telefone) => sql.conversa.get(telefone),
    historico,
    mensagens: (telefone) => sql.historico.all(telefone, 0, 300),
    listarConversas: () => sql.listar.all(),

    // Grava a mensagem do cliente. Devolve false se o WhatsApp reenviou uma mensagem já gravada.
    receberDoCliente({ telefone, nome, tipo = 'texto', texto, anexo = null, waId, quando = Date.now() }) {
      sql.criarConversa.run(telefone, nome ?? null, quando);
      const { changes } = sql.inserir.run(telefone, 'cliente', tipo, texto, anexo, waId ?? null, quando);
      if (changes) sql.tocar.run(quando, telefone);
      return changes > 0;
    },

    salvarMensagem(telefone, autor, texto, quando = Date.now()) {
      sql.inserir.run(telefone, autor, 'texto', texto, null, null, quando);
      sql.tocar.run(quando, telefone);
    },

    // Grava a resposta como o cliente a recebeu e ensina a megabrain (sem marcações):
    // "o cliente perguntou isto, a equipe respondeu aquilo".
    responderComoAtendente(telefone, enviado, aprendido = enviado, quando = Date.now()) {
      const pergunta = perguntaDoCliente(historico(telefone));
      sql.inserir.run(telefone, 'atendente', 'texto', enviado, null, null, quando);
      sql.tocar.run(quando, telefone);
      sql.aprender.run(pergunta, aprendido, quando);
    },

    // Respostas da equipe para perguntas parecidas, sem repetir a mesma resposta.
    buscarNaMegabrain(texto, limite = 6) {
      const palavras = [...new Set(texto.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].slice(0, 20);
      if (palavras.length === 0) return [];
      const vistas = new Set();
      return sql.buscar
        .all(palavras.map((p) => `"${p}"`).join(' OR '))
        .filter((e) => !vistas.has(e.resposta) && vistas.add(e.resposta))
        .slice(0, limite);
    },
    tamanhoMegabrain: () => sql.tamanhoMegabrain.get().total,

    midia: (id) => sql.midia.get(id),
    salvarMidia: (id, mime, bytes) => sql.salvarMidia.run(id, mime, bytes),
  };
}
