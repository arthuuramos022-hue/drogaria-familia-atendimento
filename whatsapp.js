import { createHmac, timingSafeEqual } from 'node:crypto';

const GRAPH = 'https://graph.facebook.com/v23.0';

export async function enviarWhatsApp(telefone, texto) {
  const resposta = await fetch(`${GRAPH}/${process.env.WHATSAPP_PHONE_ID}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: telefone, type: 'text', text: { body: texto } }),
  });
  if (!resposta.ok) throw new Error(`o WhatsApp recusou o envio (${resposta.status}): ${await resposta.text()}`);
}

// A Meta assina cada chamada do webhook com o segredo do app; sem isso, qualquer um poderia fingir ser um cliente.
export function assinaturaValida(corpo, cabecalho, segredo) {
  if (typeof cabecalho !== 'string' || !segredo) return false;
  const esperado = Buffer.from('sha256=' + createHmac('sha256', segredo).update(corpo).digest('hex'));
  const recebido = Buffer.from(cabecalho);
  return recebido.length === esperado.length && timingSafeEqual(recebido, esperado);
}

// Baixa da Meta um áudio, foto, vídeo ou documento que o cliente enviou.
export async function baixarMidiaWhatsApp(id) {
  const autorizacao = { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` };
  const info = await fetch(`${GRAPH}/${id}`, { headers: autorizacao });
  if (!info.ok) throw new Error(`a Meta não encontrou a mídia ${id} (${info.status})`);
  const { url, mime_type } = await info.json();
  const arquivo = await fetch(url, { headers: autorizacao });
  if (!arquivo.ok) throw new Error(`falha ao baixar a mídia ${id} (${arquivo.status})`);
  return { mime: mime_type, bytes: Buffer.from(await arquivo.arrayBuffer()) };
}

const MIDIAS = { image: 'imagem', audio: 'audio', video: 'video', document: 'documento', sticker: 'figurinha' };

// Tira do aviso da Meta só as mensagens de clientes: tipo, texto e anexo (id da mídia ou "latitude,longitude").
export function lerMensagens(aviso) {
  const lidas = [];
  for (const entrada of aviso?.entry ?? []) {
    for (const mudanca of entrada.changes ?? []) {
      const valor = mudanca.value ?? {};
      const nomes = Object.fromEntries((valor.contacts ?? []).map((c) => [c.wa_id, c.profile?.name]));
      for (const m of valor.messages ?? []) {
        lidas.push({ telefone: m.from, nome: nomes[m.from] ?? null, waId: m.id, ...conteudoDa(m) });
      }
    }
  }
  return lidas;
}

function conteudoDa(m) {
  if (m.type === 'text') return { tipo: 'texto', texto: m.text?.body ?? '' };
  if (m.type === 'button') return { tipo: 'texto', texto: m.button?.text ?? '' };
  if (m.type === 'interactive') {
    return { tipo: 'texto', texto: m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? '' };
  }
  if (MIDIAS[m.type]) {
    const midia = m[m.type] ?? {};
    const id = /^\d+$/.test(midia.id ?? '') ? midia.id : null; // o id vira caminho no painel: só números
    return { tipo: MIDIAS[m.type], texto: midia.caption ?? midia.filename ?? '', anexo: id };
  }
  if (m.type === 'location') {
    const { latitude, longitude, name, address } = m.location ?? {};
    const valida = Number.isFinite(latitude) && Number.isFinite(longitude);
    return { tipo: 'localizacao', texto: [name, address].filter(Boolean).join(' — '), anexo: valida ? `${latitude},${longitude}` : null };
  }
  return { tipo: 'texto', texto: `[O cliente enviou ${m.type === 'contacts' ? 'um contato' : 'um conteúdo que o painel não mostra'}]` };
}
