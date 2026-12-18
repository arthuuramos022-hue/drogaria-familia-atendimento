import { readFileSync } from 'node:fs';

const ROTEIRO = readFileSync(new URL('./roteiro.txt', import.meta.url), 'utf8');

const INSTRUCOES = `

INSTRUÇÕES PARA A IA
- Você não conversa com o cliente. Você escreve uma sugestão da próxima mensagem que o atendente da Drogaria Família vai enviar, seguindo o roteiro acima. O atendente revisa e pode mudar o texto antes de enviar.
- Responda só com o texto da mensagem, pronto para enviar, sem aspas e sem comentários.
- Se a mensagem depender de algo que a conversa não informa (valor, estoque, prazo), deixe um espaço para o atendente preencher, como R$ ___.
- Mensagens que começam com [Nota interna] vêm do sistema, não do cliente. Você não ouve áudios nem vê fotos: o atendente vê no painel.
- A seção MEGABRAIN, quando aparece, traz respostas reais que a equipe já deu a perguntas parecidas. Escreva do mesmo jeito e use as informações da loja que estiverem nelas. Não copie nomes, endereços ou telefones de outros clientes. Preços e estoque mudam: continue deixando R$ ___ para o atendente confirmar.`;

const DESCRICAO = {
  imagem: 'uma foto',
  audio: 'um áudio',
  video: 'um vídeo',
  documento: 'um documento',
  figurinha: 'uma figurinha',
  localizacao: 'a localização dele',
};

// Marca, para o cliente, as mensagens que não foram escritas por uma pessoa. No WhatsApp aparece em negrito: [IA].
export const TAG_IA = '*[IA]*';
export const semTagIa = (texto) => texto.replace(/^\s*\*?\[IA\]\*?\s*/i, '');
export const comTagIa = (texto) => `${TAG_IA} ${semTagIa(texto)}`;

export const MENSAGEM_LOJA_FECHADA = comTagIa(
  'No momento, a loja está fechada. Nosso horário de atendimento é das 8h às 22h20. ' +
  'Assim que abrirmos, vamos te mandar uma mensagem para dar continuidade ao seu atendimento. ' +
  'Em caso de emergência, ligue para o SAMU (192).',
);

const HORA_BRASILIA = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

// A loja abre às 8h00 e fecha às 22h20 (horário de Brasília).
export function lojaAberta(data) {
  const partes = Object.fromEntries(HORA_BRASILIA.formatToParts(data).map((p) => [p.type, p.value]));
  const minutos = Number(partes.hour) * 60 + Number(partes.minute);
  return minutos >= 8 * 60 && minutos < 22 * 60 + 20;
}

// Transforma o histórico gravado no formato de conversa da API: o cliente é "user", a loja é "assistant".
export function montarMensagens(historico) {
  const mensagens = historico.map(({ autor, tipo, texto }) => ({
    role: autor === 'cliente' ? 'user' : 'assistant',
    content: DESCRICAO[tipo] ? `[Nota interna] O cliente enviou ${DESCRICAO[tipo]}${texto ? `: "${texto}"` : '.'}` : semTagIa(texto),
  }));
  if (mensagens[0]?.role !== 'user') {
    mensagens.unshift({ role: 'user', content: '[Nota interna] A conversa começou por uma mensagem da loja.' });
  }
  mensagens.push({ role: 'user', content: '[Nota interna] Escreva a sugestão da próxima mensagem do atendente.' });
  return mensagens;
}

export async function sugerirResposta(claude, historico, exemplos = [], modelo = 'claude-opus-5-5') {
  const system = [{ type: 'text', text: ROTEIRO + INSTRUCOES, cache_control: { type: 'ephemeral' } }];
  if (exemplos.length) {
    const lista = exemplos.map((e) => `Cliente: ${e.pergunta || '(a equipe falou primeiro)'}\nEquipe: ${e.resposta}`).join('\n\n');
    system.push({ type: 'text', text: `MEGABRAIN\n\n${lista}` });
  }
  const resposta = await claude.beta.messages.create({
    model: modelo,
    max_tokens: 16000,
    output_config: { effort: 'low' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system,
    messages: montarMensagens(historico),
  });
  if (resposta.stop_reason === 'refusal') throw new Error('a IA se recusou a sugerir uma resposta para esta conversa');
  const texto = resposta.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text.trim())
    .filter(Boolean)
    .join('\n\n');
  if (!texto) throw new Error('a IA não devolveu nenhuma sugestão');
  return texto;
}
