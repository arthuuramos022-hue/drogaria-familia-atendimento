import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { abrirDados, JANELA_CONVERSA_MS } from '../dados.js';
import { criarBot, lojaAberta } from '../bot.js';
import { criarServidor } from '../server.js';
import { assinaturaValida, lerMensagens } from '../whatsapp.js';

const SEGREDO = 'segredo-do-app';
const SENHA = 'senha-do-painel-teste';
const CLIENTE = '5561999990000';

test('horário da loja: abre às 8h00 e fecha às 22h20 de Brasília', () => {
  const brasilia = (h, m) => new Date(Date.UTC(2026, 11, 18, h + 3, m)); // Brasília = UTC-3
  assert.equal(lojaAberta(brasilia(7, 59)), false);
  assert.equal(lojaAberta(brasilia(8, 0)), true);
  assert.equal(lojaAberta(brasilia(22, 19)), true);
  assert.equal(lojaAberta(brasilia(22, 20)), false);
  assert.equal(lojaAberta(brasilia(23, 30)), false);
});

test('assinatura da Meta e leitura das mensagens', () => {
  const corpo = Buffer.from('{"a":1}');
  const assinatura = 'sha256=' + createHmac('sha256', SEGREDO).update(corpo).digest('hex');
  assert.equal(assinaturaValida(corpo, assinatura, SEGREDO), true);
  assert.equal(assinaturaValida(corpo, assinatura, 'outro-segredo'), false);
  assert.equal(assinaturaValida(corpo, undefined, SEGREDO), false);

  const [texto, audio] = lerMensagens(avisoDaMeta([
    { id: 'w1', type: 'text', text: { body: 'Oi' } },
    { id: 'w2', type: 'audio', audio: {} },
  ]));
  assert.deepEqual(texto, { telefone: CLIENTE, nome: 'Maria', waId: 'w1', texto: 'Oi' });
  assert.match(audio.texto, /enviou um áudio/);
});

test('fluxo completo: IA responde, chama a equipe, atendente responde e devolve', async (t) => {
  const s = await subirServidor(t);

  // 1. Cliente diz oi; a IA responde.
  s.respostasClaude.push(respostaClaude([{ type: 'text', text: 'Olá! Sou a assistente virtual.' }]));
  assert.equal((await s.webhook([{ id: 'w1', type: 'text', text: { body: 'Oi' } }])).status, 200);
  await s.esperarBot();
  assert.deepEqual(s.enviadas, [[CLIENTE, 'Olá! Sou a assistente virtual.']]);

  // A Meta reenvia a mesma mensagem: não pode gerar resposta duplicada.
  await s.webhook([{ id: 'w1', type: 'text', text: { body: 'Oi' } }]);
  await s.esperarBot();
  assert.equal(s.pedidosClaude.length, 1);

  // 2. Cliente pede o medicamento; a IA avisa e chama a equipe para passar valores.
  s.respostasClaude.push(respostaClaude([
    { type: 'text', text: 'Perfeito! Um de nossos atendentes vai te informar o valor.' },
    { type: 'tool_use', id: 'tu1', name: 'chamar_equipe', input: { aviso: 'Valores: Dipirona 500 mg, 1 caixa', pausar_ia: true } },
  ], 'tool_use'));
  await s.webhook([{ id: 'w2', type: 'text', text: { body: 'Dipirona 500mg comprimido, 1 caixa, só isso' } }]);
  await s.esperarBot();
  let conversa = s.dados.conversa(CLIENTE);
  assert.equal(conversa.modo, 'equipe');
  assert.equal(conversa.aviso, 'Valores: Dipirona 500 mg, 1 caixa');
  assert.equal(s.enviadas.length, 2);
  assert.equal(s.pedidosClaude.length, 2, 'com texto já enviado, não volta à API depois da ferramenta');

  // 3. Com a IA pausada, a mensagem do cliente só fica gravada.
  await s.webhook([{ id: 'w3', type: 'text', text: { body: 'Vai demorar?' } }]);
  await s.esperarBot();
  assert.equal(s.pedidosClaude.length, 2);

  // 4. Atendente passa o valor pelo painel.
  const envio = await s.painel(`/api/conversas/${CLIENTE}/enviar`, { method: 'POST', body: JSON.stringify({ texto: 'Dipirona 500 mg: R$ 8,90. Temos em estoque.' }) });
  assert.equal(envio.status, 200);
  assert.deepEqual(s.enviadas.at(-1), [CLIENTE, 'Dipirona 500 mg: R$ 8,90. Temos em estoque.']);

  // 5. Atendente devolve; a IA retoma vendo a mensagem do atendente.
  s.respostasClaude.push(respostaClaude([{ type: 'text', text: 'Deseja continuar com o pedido?' }]));
  assert.equal((await s.painel(`/api/conversas/${CLIENTE}/devolver`, { method: 'POST' })).status, 200);
  await s.esperarBot();
  const pedido = s.pedidosClaude.at(-1);
  assert.equal(pedido.messages[0].role, 'user');
  assert.equal(pedido.messages.at(-1).role, 'user', 'a API não aceita terminar com mensagem da assistente');
  assert.ok(pedido.messages.some((m) => m.content === '[Atendente] Dipirona 500 mg: R$ 8,90. Temos em estoque.'));
  conversa = s.dados.conversa(CLIENTE);
  assert.equal(conversa.modo, 'ia');
  assert.equal(conversa.aviso, null);
  assert.equal(s.enviadas.at(-1)[1], 'Deseja continuar com o pedido?');
});

test('se a IA chama a equipe sem escrever, ela volta uma vez para escrever ao cliente', async (t) => {
  const s = await subirServidor(t);
  s.respostasClaude.push(
    respostaClaude([{ type: 'tool_use', id: 'tu1', name: 'chamar_equipe', input: { aviso: 'Fraldas', pausar_ia: true } }], 'tool_use'),
    respostaClaude([{ type: 'text', text: 'Certo! Vou passar o seu pedido para a nossa equipe.' }]),
  );
  await s.webhook([{ id: 'w1', type: 'text', text: { body: 'Quero fralda tamanho G' } }]);
  await s.esperarBot();
  assert.equal(s.pedidosClaude.length, 2);
  assert.equal(s.pedidosClaude[1].messages.at(-1).content[0].type, 'tool_result');
  assert.deepEqual(s.enviadas, [[CLIENTE, 'Certo! Vou passar o seu pedido para a nossa equipe.']]);
});

test('falha da IA passa a conversa para a equipe em vez de deixar o cliente sem resposta', async (t) => {
  const s = await subirServidor(t);
  s.respostasClaude.push(new Error('API fora do ar'));
  await s.webhook([{ id: 'w1', type: 'text', text: { body: 'Oi' } }]);
  await s.esperarBot();
  const conversa = s.dados.conversa(CLIENTE);
  assert.equal(conversa.modo, 'equipe');
  assert.match(conversa.aviso, /API fora do ar/);
});

test('depois de 12 horas parada, a conversa volta para a IA', () => {
  const dados = abrirDados(':memory:');
  const inicio = Date.now() - JANELA_CONVERSA_MS - 60_000;
  dados.receberDoCliente({ telefone: CLIENTE, texto: 'Oi', waId: 'w1', quando: inicio });
  dados.chamarEquipe(CLIENTE, 'Pedido fechado', true);
  dados.receberDoCliente({ telefone: CLIENTE, texto: 'Oi de novo', waId: 'w2' });
  assert.equal(dados.conversa(CLIENTE).modo, 'ia');
  assert.deepEqual(dados.historico(CLIENTE).map((m) => m.texto), ['Oi de novo']);
});

test('segurança: webhook sem assinatura e painel sem senha são recusados', async (t) => {
  const s = await subirServidor(t);
  const semAssinatura = await fetch(s.url + '/webhook', { method: 'POST', body: '{}' });
  assert.equal(semAssinatura.status, 401);
  assert.equal((await fetch(s.url + '/')).status, 401);
  assert.equal((await fetch(s.url + '/api/conversas', { headers: { Authorization: 'Basic ' + btoa('x:errada') } })).status, 401);
  assert.equal((await s.painel('/api/conversas')).status, 200);
  const verificacao = await fetch(s.url + '/webhook?hub.mode=subscribe&hub.verify_token=token-verif&hub.challenge=123');
  assert.equal(await verificacao.text(), '123');
});

// --- ajudantes ---

function avisoDaMeta(mensagens) {
  return {
    entry: [{ changes: [{ value: {
      contacts: [{ wa_id: CLIENTE, profile: { name: 'Maria' } }],
      messages: mensagens.map((m) => ({ from: CLIENTE, timestamp: '1766000000', ...m })),
    } }] }],
  };
}

function respostaClaude(content, stop_reason = 'end_turn') {
  return { content, stop_reason };
}

async function subirServidor(t) {
  const dados = abrirDados(':memory:');
  const enviadas = [];
  const pedidosClaude = [];
  const respostasClaude = [];
  const claude = { beta: { messages: { create: async (pedido) => {
    pedidosClaude.push(structuredClone(pedido));
    const r = respostasClaude.shift();
    if (!r || r instanceof Error) throw r ?? new Error('resposta de teste faltando');
    return r;
  } } } };
  const enviar = async (telefone, texto) => { enviadas.push([telefone, texto]); };
  const botReal = criarBot({ dados, enviar, claude });
  const pendentes = [];
  const bot = { agendar: (telefone) => { const p = botReal.agendar(telefone); pendentes.push(p); return p; } };

  const servidor = criarServidor({ dados, bot, enviar, segredoApp: SEGREDO, tokenVerificacao: 'token-verif', senhaPainel: SENHA });
  await new Promise((ok) => servidor.listen(0, ok));
  t.after(() => servidor.close());
  const url = `http://localhost:${servidor.address().port}`;

  return {
    url, dados, enviadas, pedidosClaude, respostasClaude,
    esperarBot: () => Promise.all(pendentes),
    webhook(mensagens) {
      const corpo = JSON.stringify(avisoDaMeta(mensagens));
      const assinatura = 'sha256=' + createHmac('sha256', SEGREDO).update(corpo).digest('hex');
      return fetch(url + '/webhook', { method: 'POST', body: corpo, headers: { 'X-Hub-Signature-256': assinatura } });
    },
    painel: (caminho, opcoes = {}) => fetch(url + caminho, {
      ...opcoes,
      headers: { Authorization: 'Basic ' + btoa('equipe:' + SENHA), 'Content-Type': 'application/json' },
    }),
  };
}
