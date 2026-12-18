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

const TIPOS = {
  audio: 'um áudio',
  image: 'uma imagem',
  video: 'um vídeo',
  document: 'um documento',
  sticker: 'uma figurinha',
  location: 'uma localização',
  contacts: 'um contato',
};

// Tira do aviso da Meta só as mensagens de clientes, já como texto.
export function lerMensagens(aviso) {
  const lidas = [];
  for (const entrada of aviso?.entry ?? []) {
    for (const mudanca of entrada.changes ?? []) {
      const valor = mudanca.value ?? {};
      const nomes = Object.fromEntries((valor.contacts ?? []).map((c) => [c.wa_id, c.profile?.name]));
      for (const m of valor.messages ?? []) {
        lidas.push({
          telefone: m.from,
          nome: nomes[m.from] ?? null,
          waId: m.id,
          texto: textoDa(m),
        });
      }
    }
  }
  return lidas;
}

function textoDa(m) {
  if (m.type === 'text') return m.text?.body ?? '';
  if (m.type === 'button') return m.button?.text ?? '';
  if (m.type === 'interactive') return m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? '';
  const legenda = m[m.type]?.caption ? ` com a legenda: "${m[m.type].caption}"` : '';
  return `[O cliente enviou ${TIPOS[m.type] ?? 'um conteúdo'}${legenda}. O painel ainda não mostra áudios, fotos e arquivos.]`;
}
