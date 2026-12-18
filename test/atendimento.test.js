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
const OUTRO = '5561988887777';
const brasilia = (h, m) => new Date(Date.UTC(2026, 11, 18, h + 3, m)); // Brasília = UTC-3

test('horário da loja: abre às 8h00 e fecha às 22h20 de Brasília', () => {
  assert.equal(lojaAberta(brasilia(7, 59)), false);
  assert.equal(lojaAberta(brasilia(8, 0)), true);
  assert.equal(lojaAberta(brasilia(22, 19)), true);
  assert.equal(lojaAberta(brasilia(22, 20)), false);
  assert.equal(lojaAberta(brasilia(23, 30)), false);
});

test('assinatura da Meta e leitura de texto, áudio, foto e localização', () => {
  const corpo = Buffer.from('{"a":1}');
  const assinatura = 'sha256=' + createHmac('sha256', SEGREDO).update(corpo).digest('hex');
  assert.equal(assinaturaValida(corpo, assinatura, SEGREDO), true);
  assert.equal(assinaturaValida(corpo, assinatura, 'outro-segredo'), false);
  assert.equal(assinaturaValida(corpo, undefined, SEGREDO), false);

  const [texto, audio, foto, local, falsa] = lerMensagens(avisoDaMeta([
    { id: 'w1', type: 'text', text: { body: 'Oi' } },
    { id: 'w2', type: 'audio', audio: { id: '111', mime_type: 'audio/ogg; codecs=opus' } },
    { id: 'w3', type: 'image', image: { id: '222', caption: 'essa caixa' } },
    { id: 'w4', type: 'location', location: { latitude: -15.82, longitude: -47.97, name: 'Casa' } },
    { id: 'w5', type: 'image', image: { id: '../segredo' } },
  ]));
  assert.deepEqual(texto, { telefone: CLIENTE, nome: 'Maria', waId: 'w1', tipo: 'texto', texto: 'Oi' });
  assert.deepEqual([audio.tipo, audio.anexo, audio.texto], ['audio', '111', '']);
  assert.deepEqual([foto.tipo, foto.anexo, foto.texto], ['imagem', '222', 'essa caixa']);
  assert.deepEqual([local.tipo, local.anexo, local.texto], ['localizacao', '-15.82,-47.97', 'Casa']);
  assert.equal(falsa.anexo, null, 'id de mídia que não é número é descartado');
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
  s.sugestoes.push('Por favor, me informe a dosagem.');
  const sugestao = await s.painel(`/api/conversas/${CLIENTE}/sugerir`, { method: 'POST' });
  assert.deepEqual(await sugestao.json(), { texto: 'Por favor, me informe a dosagem.' });
  assert.deepEqual(s.pedidos[0].historico.map((m) => m.texto), ['Preciso de dipirona']);
  assert.deepEqual(s.enviadas, [], 'sugerir não envia nada ao cliente');

  // Atendente revisa e envia.
  const envio = await s.painel(`/api/conversas/${CLIENTE}/enviar`, { method: 'POST', body: JSON.stringify({ texto: 'Qual a dosagem?' }) });
  assert.equal(envio.status, 200);
  assert.deepEqual(s.enviadas, [[CLIENTE, 'Qual a dosagem?']]);
  [conversa] = await (await s.painel('/api/conversas')).json();
  assert.equal(conversa.aguardando, 0);
});

test('tag [IA]: mensagem feita com a sugestão sai marcada; a megabrain e a IA veem o texto sem a tag', async (t) => {
  const s = await subirServidor(t, brasilia(10, 0));
  await s.webhook([{ id: 'w1', type: 'text', text: { body: 'Vocês entregam no Guará?' } }]);
  const enviar = (corpo) => s.painel(`/api/conversas/${CLIENTE}/enviar`, { method: 'POST', body: JSON.stringify(corpo) });

  await enviar({ texto: 'Entregamos sim!', ia: true });
  await enviar({ texto: '*[IA]* Prazo médio de 20 minutos.', ia: true }); // a tag não sai dobrada
  await enviar({ texto: '[IA] Sou eu, a Ana.', ia: false }); // sem a caixinha, ninguém finge ser a IA
  assert.deepEqual(s.enviadas.map(([, texto]) => texto), [
    '*[IA]* Entregamos sim!',
    '*[IA]* Prazo médio de 20 minutos.',
    'Sou eu, a Ana.',
  ]);
  assert.equal(s.dados.mensagens(CLIENTE)[1].texto, '*[IA]* Entregamos sim!', 'o painel mostra o que o cliente recebeu');
  assert.deepEqual(s.dados.buscarNaMegabrain('entregam guará').map((e) => e.resposta), ['Entregamos sim!']);
  assert.equal(montarMensagens(s.dados.historico(CLIENTE))[1].content, 'Entregamos sim!');
  assert.ok(MENSAGEM_LOJA_FECHADA.startsWith('*[IA]* No momento'), 'a mensagem automática também é marcada');
});

test('megabrain: cada resposta da equipe vira exemplo para perguntas parecidas de outros clientes', async (t) => {
  const s = await subirServidor(t, brasilia(10, 0));
  await s.webhook([{ id: 'w1', type: 'text', text: { body: 'Vocês têm losartana 50mg?' } }]);
  await s.painel(`/api/conversas/${CLIENTE}/enviar`, { method: 'POST', body: JSON.stringify({ texto: 'Temos sim! Losartana 50 mg, caixa com 30 comprimidos.' }) });
  assert.deepEqual(await (await s.painel('/api/megabrain')).json(), { total: 1 });

  await s.webhook([{ id: 'w2', type: 'text', text: { body: 'Boa noite, tem losartana?' }, from: OUTRO }]);
  s.sugestoes.push('Temos sim!');
  await s.painel(`/api/conversas/${OUTRO}/sugerir`, { method: 'POST' });
  assert.deepEqual(s.pedidos[0].exemplos.map((e) => ({ ...e })), [
    { pergunta: 'Vocês têm losartana 50mg?', resposta: 'Temos sim! Losartana 50 mg, caixa com 30 comprimidos.' },
  ]);

  // Pergunta sem nada em comum não traz exemplo.
  await s.webhook([{ id: 'w3', type: 'text', text: { body: 'Qual o endereço da loja?' }, from: '5561977776666' }]);
  s.sugestoes.push('QE 02 EPTG');
  await s.painel('/api/conversas/5561977776666/sugerir', { method: 'POST' });
  assert.deepEqual(s.pedidos[1].exemplos, []);
});

test('áudio e foto: o painel recebe o arquivo, guardado no banco, sem poder rodar código', async (t) => {
  const s = await subirServidor(t, brasilia(10, 0));
  s.midiasNaMeta.set('111', { mime: 'audio/ogg; codecs=opus', bytes: Buffer.from('OggS-audio') });
  s.midiasNaMeta.set('333', { mime: 'text/html', bytes: Buffer.from('<script>alert(1)</script>') });
  await s.webhook([{ id: 'w1', type: 'audio', audio: { id: '111' } }]);
  await new Promise((ok) => setImmediate(ok));
  assert.equal(s.dados.midia('111').mime, 'audio/ogg; codecs=opus', 'baixada assim que chega');

  s.midiasNaMeta.clear(); // a Meta apagou: o painel continua servindo a cópia guardada
  const audio = await s.painel('/api/midias/111');
  assert.equal(audio.status, 200);
  assert.equal(audio.headers.get('content-type'), 'audio/ogg; codecs=opus');
  assert.equal(audio.headers.get('content-disposition'), 'inline');
  assert.match(audio.headers.get('content-security-policy'), /sandbox/);
  assert.equal(Buffer.from(await audio.arrayBuffer()).toString(), 'OggS-audio');

  s.midiasNaMeta.set('333', { mime: 'text/html', bytes: Buffer.from('<script>alert(1)</script>') });
  const pagina = await s.painel('/api/midias/333');
  assert.equal(pagina.headers.get('content-disposition'), 'attachment', 'arquivo estranho é baixado, não aberto no painel');

  assert.equal((await fetch(s.url + '/api/midias/111')).status, 401, 'sem senha não vê mídia');
});

test('com a loja fechada, o sistema avisa uma vez por conversa', async (t) => {
  const s = await subirServidor(t, brasilia(23, 0));
  await s.webhook([{ id: 'w1', type: 'text', text: { body: 'Oi' } }, { id: 'w2', type: 'text', text: { body: 'Tem dipirona?' } }]);
  await s.webhook([{ id: 'w3', type: 'text', text: { body: 'Alô?' } }]);
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(s.enviadas, [[CLIENTE, MENSAGEM_LOJA_FECHADA]]);
  assert.deepEqual(s.dados.mensagens(CLIENTE).map((m) => m.autor), ['cliente', 'automatica', 'cliente', 'cliente']);
});

test('depois que o cliente manda a localização, nada é respondido automaticamente', async (t) => {
  const s = await subirServidor(t, brasilia(23, 0));
  await s.webhook([{ id: 'w1', type: 'location', location: { latitude: -15.8, longitude: -47.9 } }]);
  await s.webhook([{ id: 'w2', type: 'text', text: { body: 'Já mandei o endereço' } }]);
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(s.enviadas, []);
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

test('pedido para a IA: papéis, mídia descrita, megabrain no sistema e nenhuma ferramenta', async () => {
  const mensagens = montarMensagens([
    { autor: 'atendente', tipo: 'texto', texto: 'Bom dia!' },
    { autor: 'cliente', tipo: 'audio', texto: '' },
    { autor: 'atendente', tipo: 'texto', texto: 'Qual a dosagem?' },
  ]);
  assert.deepEqual(mensagens.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  assert.equal(mensagens[2].content, '[Nota interna] O cliente enviou um áudio.');
  assert.match(mensagens.at(-1).content, /\[Nota interna\]/);

  let pedido;
  const claude = { beta: { messages: { create: async (p) => { pedido = p; return { stop_reason: 'end_turn', content: [{ type: 'text', text: ' Sugestão ' }] }; } } } };
  const exemplos = [{ pergunta: 'Tem losartana?', resposta: 'Temos sim!' }];
  assert.equal(await sugerirResposta(claude, [{ autor: 'cliente', tipo: 'texto', texto: 'Oi' }], exemplos), 'Sugestão');
  assert.equal(pedido.model, 'claude-opus-5-5');
  assert.equal(pedido.tools, undefined, 'a IA não tem ferramentas: não age sozinha');
  assert.match(pedido.system[1].text, /MEGABRAIN[\s\S]*Cliente: Tem losartana\?\nEquipe: Temos sim!/);

  const recusa = { beta: { messages: { create: async () => ({ stop_reason: 'refusal', content: [] }) } } };
  await assert.rejects(sugerirResposta(recusa, [{ autor: 'cliente', tipo: 'texto', texto: 'Oi' }]), /recusou/);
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
  const pedidos = [];
  const midiasNaMeta = new Map();
  const enviar = async (telefone, texto) => { enviadas.push([telefone, texto]); };
  const sugerir = async (historico, exemplos) => {
    pedidos.push({ historico, exemplos });
    const r = sugestoes.shift();
    if (r instanceof Error) throw r;
    return r;
  };
  const baixarMidia = async (id) => {
    if (!midiasNaMeta.has(id)) throw new Error(`mídia ${id} não existe`);
    return midiasNaMeta.get(id);
  };

  const servidor = criarServidor({ dados, enviar, sugerir, baixarMidia, agora: () => horario, segredoApp: SEGREDO, tokenVerificacao: 'token-verif', senhaPainel: SENHA });
  await new Promise((ok) => servidor.listen(0, ok));
  t.after(() => servidor.close());
  const url = `http://localhost:${servidor.address().port}`;

  return {
    url, dados, enviadas, sugestoes, pedidos, midiasNaMeta,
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
