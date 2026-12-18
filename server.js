import http from 'node:http';
import { readFileSync } from 'node:fs';
import { timingSafeEqual, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { assinaturaValida, lerMensagens } from './whatsapp.js';
import { lojaAberta, MENSAGEM_LOJA_FECHADA, comTagIa, semTagIa } from './ia.js';
import { perguntaDoCliente } from './dados.js';

const PAINEL = readFileSync(new URL('./painel.html', import.meta.url));
const LIMITE_CORPO = 1024 * 1024;
// Só estes tipos abrem dentro do painel; o resto (documentos etc.) é baixado como arquivo.
const MIDIA_NA_TELA = /^(image\/(jpeg|png|webp|gif)|audio\/[\w.+-]+|video\/[\w.+-]+)(;.*)?$/;

export function criarServidor({ dados, enviar, sugerir, baixarMidia, agora = () => new Date(), segredoApp, tokenVerificacao, senhaPainel }) {
  // A mídia é guardada no banco na primeira vez, porque a Meta só a mantém por um tempo.
  async function obterMidia(id) {
    const guardada = dados.midia(id);
    if (guardada) return guardada;
    const { mime, bytes } = await baixarMidia(id);
    dados.salvarMidia(id, mime, bytes);
    return { mime, dados: bytes };
  }

  // Com a loja fechada, o sistema avisa o cliente uma vez por conversa. Fora isso, só pessoas respondem.
  // Se o cliente mandou a localização, a equipe já está cuidando do pedido: nada automático.
  function avisarLojaFechada(telefone) {
    if (dados.historico(telefone).some((m) => m.autor === 'automatica' || m.tipo === 'localizacao')) return;
    // Grava antes de enviar, para que duas mensagens seguidas do cliente não gerem dois avisos.
    dados.salvarMensagem(telefone, 'automatica', MENSAGEM_LOJA_FECHADA);
    enviar(telefone, MENSAGEM_LOJA_FECHADA).catch((erro) => console.error(`Aviso de loja fechada não enviado para ${telefone}:`, erro));
  }

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      // --- WhatsApp (Meta) ---
      if (url.pathname === '/webhook' && req.method === 'GET') {
        const ok = url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === tokenVerificacao;
        return ok ? enviarTexto(res, 200, url.searchParams.get('hub.challenge') ?? '') : enviarTexto(res, 403, 'Token inválido');
      }
      if (url.pathname === '/webhook' && req.method === 'POST') {
        const corpo = await lerCorpo(req);
        if (!assinaturaValida(corpo, req.headers['x-hub-signature-256'], segredoApp)) return enviarTexto(res, 401, 'Assinatura inválida');
        enviarTexto(res, 200, 'ok'); // a Meta reenvia se a resposta demorar; o trabalho continua depois
        for (const m of lerMensagens(JSON.parse(corpo))) {
          if (!dados.receberDoCliente(m)) continue;
          if (m.anexo && m.tipo !== 'localizacao') obterMidia(m.anexo).catch((erro) => console.error(`Mídia ${m.anexo}:`, erro));
          if (!lojaAberta(agora())) avisarLojaFechada(m.telefone);
        }
        return;
      }

      // --- Painel dos atendentes (protegido por senha) ---
      if (!senhaCorreta(req.headers.authorization, senhaPainel)) {
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Painel Drogaria Familia", charset="UTF-8"' });
        return res.end('Senha necessária');
      }
      if (url.pathname === '/' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(PAINEL);
      }
      if (url.pathname === '/api/conversas' && req.method === 'GET') return enviarJson(res, 200, dados.listarConversas());
      if (url.pathname === '/api/megabrain' && req.method === 'GET') return enviarJson(res, 200, { total: dados.tamanhoMegabrain() });

      const midia = url.pathname.match(/^\/api\/midias\/(\d+)$/);
      if (midia && req.method === 'GET') {
        const { mime, dados: bytes } = await obterMidia(midia[1]);
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Disposition': MIDIA_NA_TELA.test(mime) ? 'inline' : 'attachment',
          'Content-Security-Policy': "default-src 'none'; sandbox", // um arquivo do cliente nunca roda código no painel
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, max-age=86400',
        });
        return res.end(bytes);
      }

      const rota = url.pathname.match(/^\/api\/conversas\/(\d{8,15})(?:\/(enviar|sugerir))?$/);
      if (!rota || !dados.conversa(rota[1])) return enviarJson(res, 404, { erro: 'Conversa não encontrada' });
      const [, telefone, acao] = rota;

      if (!acao && req.method === 'GET') {
        return enviarJson(res, 200, { conversa: dados.conversa(telefone), mensagens: dados.mensagens(telefone) });
      }
      if (acao === 'enviar' && req.method === 'POST') {
        const corpo = JSON.parse(await lerCorpo(req));
        const texto = semTagIa(String(corpo.texto ?? '')).trim();
        if (!texto) return enviarJson(res, 400, { erro: 'Escreva uma mensagem' });
        const enviado = corpo.ia === true ? comTagIa(texto) : texto; // texto feito com a sugestão da IA vai marcado
        await enviar(telefone, enviado);
        dados.responderComoAtendente(telefone, enviado, texto);
        return enviarJson(res, 200, { ok: true });
      }
      if (acao === 'sugerir' && req.method === 'POST') {
        const historico = dados.historico(telefone);
        const pergunta = perguntaDoCliente(historico) || historico.findLast((m) => m.autor === 'cliente')?.texto || '';
        return enviarJson(res, 200, { texto: await sugerir(historico, dados.buscarNaMegabrain(pergunta)) });
      }
      enviarJson(res, 405, { erro: 'Ação não permitida' });
    } catch (erro) {
      console.error(`${req.method} ${url.pathname}:`, erro);
      if (!res.headersSent) enviarJson(res, erro instanceof SyntaxError ? 400 : 502, { erro: erro.message });
    }
  });
}

function senhaCorreta(cabecalho, senha) {
  const [tipo, valor] = String(cabecalho ?? '').split(' ');
  if (tipo !== 'Basic' || !valor) return false;
  const recebida = Buffer.from(valor, 'base64').toString().split(':').slice(1).join(':');
  // Compara os resumos, que têm sempre o mesmo tamanho, para não vazar nada pelo tempo de resposta.
  const resumo = (s) => createHash('sha256').update(s).digest();
  return timingSafeEqual(resumo(recebida), resumo(senha));
}

async function lerCorpo(req) {
  const partes = [];
  let tamanho = 0;
  for await (const parte of req) {
    tamanho += parte.length;
    if (tamanho > LIMITE_CORPO) throw new SyntaxError('Corpo grande demais');
    partes.push(parte);
  }
  return Buffer.concat(partes);
}

function enviarTexto(res, status, texto) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(texto);
}

function enviarJson(res, status, dadosJson) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(dadosJson));
}

// Execução direta: `npm start`
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const { abrirDados } = await import('./dados.js');
  const { sugerirResposta } = await import('./ia.js');
  const { enviarWhatsApp, baixarMidiaWhatsApp } = await import('./whatsapp.js');

  const faltando = ['ANTHROPIC_API_KEY', 'WHATSAPP_TOKEN', 'WHATSAPP_PHONE_ID', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN', 'PAINEL_SENHA']
    .filter((nome) => !process.env[nome]);
  if (faltando.length) {
    console.error(`Configure no arquivo .env: ${faltando.join(', ')}`);
    process.exit(1);
  }
  if (process.env.PAINEL_SENHA.length < 12) {
    console.error('PAINEL_SENHA precisa ter pelo menos 12 caracteres.');
    process.exit(1);
  }

  const dados = abrirDados(process.env.DB_PATH ?? 'dados.db');
  const claude = new Anthropic();
  const porta = Number(process.env.PORT ?? 3000);
  criarServidor({
    dados,
    enviar: enviarWhatsApp,
    sugerir: (historico, exemplos) => sugerirResposta(claude, historico, exemplos),
    baixarMidia: baixarMidiaWhatsApp,
    segredoApp: process.env.WHATSAPP_APP_SECRET,
    tokenVerificacao: process.env.WHATSAPP_VERIFY_TOKEN,
    senhaPainel: process.env.PAINEL_SENHA,
  }).listen(porta, () => console.log(`Drogaria Família no ar: http://localhost:${porta}`));
}
