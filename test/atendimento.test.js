import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { abrirDados } from '../dados.js';
import { lojaAberta, montarMensagens, sugerirResposta, MENSAGEM_LOJA_FECHADA } from '../ia.js';
import { criarServidor } from '../server.js';
import { assinaturaValida, lerMensagens } from '../whatsapp.js';

const SEGREDO = 'segredo-do-app';
const SENHA = 'senha-do-painel-teste';
const CLIENTE = '5561999990000';
const brasilia = (h, m) => new Date(Date.UTC(2026, 11, 18, h + 3, m)); // Brasília = UTC-3

test('horário da loja: abre às 8h00 e fecha às 22h20 de Brasília', () => {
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

test('com a loja aberta, ninguém responde sozinho: a conversa fica aguardando o atendente', async (t) => {
  const s = await subirServidor(t, brasilia(10, 0));
  assert.equal((await s.webhook([{ id: 'w1', type: 'text', text: { body: 'Preciso de dipirona' } }])).status, 200);
  assert.deepEqual(s.enviadas, []);
  let [conversa] = await (await s.painel('/api/conversas')).json();
  assert.equal(conversa.aguardando, 1);

  // A Meta reenvia a mesma mensagem: não pode duplicar.
  await s.webhook([{ id: 'w1', type: 'text', text: { body: 'Preciso de dipirona' } }]);
  assert.equal(s.dados.mensagens(CLIENTE).length, 1);

  // Atendente pede uma sugestão: a IA recebe a conversa e devolve só o texto.
  s.sugestoes.push('Por favor, me informe a dosagem e se é comprimido ou gotas.');
  const sugestao = await s.painel(`/api/conversas/${CLIENTE}/sugerir`, { method: 'POST' });
  assert.deepEqual(await sugestao.json(), { texto: 'Por favor, me informe a dosagem e se é comprimido ou gotas.' });
  assert.deepEqual(s.historicosPedidos[0].map((m) => m.texto), ['Preciso de dipirona']);
  assert.deepEqual(s.enviadas, [], 'sugerir não envia nada ao cliente');

  // Atendente revisa e envia.
  const envio = await s.painel(`/api/conversas/${CLIENTE}/enviar`, { method: 'POST', body: JSON.stringify({ texto: 'Qual a dosagem?' }) });
  assert.equal(envio.status, 200);
  assert.deepEqual(s.enviadas, [[CLIENTE, 'Qual a dosagem?']]);
  [conversa] = await (await s.painel('/api/conversas')).json();
  assert.equal(conversa.aguardando, 0);
});

test('com a loja fechada, o sistema avisa uma vez por conversa', async (t) => {
  const s = await subirServidor(t, brasilia(23, 0));
  await s.webhook([{ id: 'w1', type: 'text', text: { body: 'Oi' } }, { id: 'w2', type: 'text', text: { body: 'Tem dipirona?' } }]);
  await s.webhook([{ id: 'w3', type: 'text', text: { body: 'Alô?' } }]);
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(s.enviadas, [[CLIENTE, MENSAGEM_LOJA_FECHADA]]);
  assert.deepEqual(s.dados.mensagens(CLIENTE).map((m) => m.autor), ['cliente', 'automatica', 'cliente', 'cliente']);
});

test('falha da IA aparece para o atendente, sem enviar nada ao cliente', async (t) => {
  const s = await subirServidor(t, brasilia(10, 0));
  await s.webhook([{ id: 'w1', type: 'text', text: { body: 'Oi' } }]);
  s.sugestoes.push(new Error('API fora do ar'));
  const r = await s.painel(`/api/conversas/${CLIENTE}/sugerir`, { method: 'POST' });
  assert.equal(r.status, 502);
  assert.match((await r.json()).erro, /API fora do ar/);
  assert.deepEqual(s.enviadas, []);
});

test('pedido para a IA: cliente como user, loja como assistant, terminando com o pedido de sugestão', async () => {
  const mensagens = montarMensagens([
    { autor: 'atendente', texto: 'Bom dia!' },
    { autor: 'cliente', texto: 'Quero losartana' },
    { autor: 'atendente', texto: 'Qual a dosagem?' },
  ]);
  assert.deepEqual(mensagens.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  assert.match(mensagens.at(-1).content, /\[Nota interna\]/);

  let pedido;
  const claude = { beta: { messages: { create: async (p) => { pedido = p; return { stop_reason: 'end_turn', content: [{ type: 'text', text: ' Sugestão ' }] }; } } } };
  assert.equal(await sugerirResposta(claude, [{ autor: 'cliente', texto: 'Oi' }]), 'Sugestão');
  assert.equal(pedido.model, 'claude-opus-5-5');
  assert.equal(pedido.tools, undefined, 'a IA não tem ferramentas: não age sozinha');

  const recusa = { beta: { messages: { create: async () => ({ stop_reason: 'refusal', content: [] }) } } };
  await assert.rejects(sugerirResposta(recusa, [{ autor: 'cliente', texto: 'Oi' }]), /recusou/);
});

test('segurança: webhook sem assinatura e painel sem senha são recusados', async (t) => {
  const s = await subirServidor(t, brasilia(10, 0));
  assert.equal((await fetch(s.url + '/webhook', { method: 'POST', body: '{}' })).status, 401);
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

async function subirServidor(t, horario) {
  const dados = abrirDados(':memory:');
  const enviadas = [];
  const sugestoes = [];
  const historicosPedidos = [];
  const enviar = async (telefone, texto) => { enviadas.push([telefone, texto]); };
  const sugerir = async (historico) => {
    historicosPedidos.push(historico);
    const r = sugestoes.shift();
    if (r instanceof Error) throw r;
    return r;
  };

  const servidor = criarServidor({ dados, enviar, sugerir, agora: () => horario, segredoApp: SEGREDO, tokenVerificacao: 'token-verif', senhaPainel: SENHA });
  await new Promise((ok) => servidor.listen(0, ok));
  t.after(() => servidor.close());
  const url = `http://localhost:${servidor.address().port}`;

  return {
    url, dados, enviadas, sugestoes, historicosPedidos,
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
