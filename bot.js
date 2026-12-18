import { readFileSync } from 'node:fs';

const ROTEIRO = readFileSync(new URL('./roteiro.txt', import.meta.url), 'utf8');

const INSTRUCOES_DO_SISTEMA = `

INSTRUÇÕES TÉCNICAS DO SISTEMA
- Escreva apenas o texto que vai para o cliente no WhatsApp.
- Mensagens que começam com [Atendente] foram enviadas ao cliente por uma pessoa da equipe. Nunca use esse prefixo.
- Mensagens que começam com [Nota interna] vêm do sistema, não do cliente.
- Sempre que o roteiro mandar transferir, chamar ou passar para a equipe, aguardar a equipe ou avisar a equipe de um pedido fechado, use a ferramenta chamar_equipe. Escreva a mensagem para o cliente antes de usar a ferramenta, na mesma resposta.
- Com a loja fechada, depois de responder ao cliente, use chamar_equipe com pausar_ia = false e um aviso como "Cliente escreveu com a loja fechada: <resumo>", para a equipe retomar na abertura.`;

const CHAMAR_EQUIPE = {
  name: 'chamar_equipe',
  description:
    'Avisa a equipe da farmácia no painel de atendimento. Use para passar valores e disponibilidade, ' +
    'outros produtos, reclamações, pedidos de atendente, emergências, pedidos fechados e mensagens com a loja fechada.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: {
      aviso: {
        type: 'string',
        description:
          'O que a equipe precisa fazer, com os dados do pedido (medicamentos, dosagem, forma, quantidade, endereço, pagamento e troco, quando houver).',
      },
      pausar_ia: {
        type: 'boolean',
        description:
          'true quando uma pessoa precisa assumir a conversa (valores, outros produtos, reclamação, pedido de atendente, emergência com a loja aberta). ' +
          'false quando é só um aviso e você continua respondendo (pedido fechado, loja fechada, emergência com a loja fechada).',
      },
    },
    required: ['aviso', 'pausar_ia'],
    additionalProperties: false,
  },
};

const HORA_BRASILIA = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  weekday: 'long',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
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

export function situacaoAgora(data = new Date()) {
  return `Agora: ${HORA_BRASILIA.format(data)} (horário de Brasília). A loja está ${lojaAberta(data) ? 'ABERTA' : 'FECHADA'}.`;
}

// Transforma o histórico gravado no formato de conversa que a API espera.
export function montarMensagens(historico) {
  const mensagens = historico.map(({ autor, texto }) =>
    autor === 'cliente'
      ? { role: 'user', content: texto }
      : { role: 'assistant', content: autor === 'atendente' ? `[Atendente] ${texto}` : texto },
  );
  if (mensagens[0]?.role !== 'user') {
    mensagens.unshift({ role: 'user', content: '[Nota interna] A conversa começou por uma mensagem da equipe.' });
  }
  if (mensagens.at(-1)?.role !== 'user') {
    mensagens.push({
      role: 'user',
      content: '[Nota interna] A equipe devolveu a conversa para você. Continue o atendimento seguindo o roteiro, sem repetir o que já foi dito.',
    });
  }
  return mensagens;
}

export function criarBot({ dados, enviar, claude, modelo = 'claude-opus-5-5' }) {
  async function responder(telefone) {
    const conversa = dados.conversa(telefone);
    if (conversa?.modo !== 'ia') return;
    const historico = dados.historico(telefone);
    if (historico.length === 0 || historico.at(-1).autor === 'ia') return; // nada novo para responder

    const mensagens = montarMensagens(historico);
    try {
      for (let volta = 0; volta < 3; volta++) {
        const resposta = await claude.beta.messages.create({
          model: modelo,
          max_tokens: 16000,
          output_config: { effort: 'low' },
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          tools: [CHAMAR_EQUIPE],
          system: [
            { type: 'text', text: ROTEIRO + INSTRUCOES_DO_SISTEMA, cache_control: { type: 'ephemeral' } },
            { type: 'text', text: situacaoAgora() },
          ],
          messages: mensagens,
        });
        if (resposta.stop_reason === 'refusal') throw new Error('a IA se recusou a responder esta mensagem');

        const texto = resposta.content
          .filter((b) => b.type === 'text')
          .map((b) => b.text.trim())
          .filter(Boolean)
          .join('\n\n');
        if (texto) {
          await enviar(telefone, texto);
          dados.salvarMensagem(telefone, 'ia', texto);
        }

        const chamadas = resposta.content.filter((b) => b.type === 'tool_use');
        for (const { input } of chamadas) dados.chamarEquipe(telefone, input.aviso, input.pausar_ia);
        // Só volta à API se a IA chamou a equipe antes de escrever ao cliente.
        if (chamadas.length === 0 || texto) return;
        mensagens.push(
          { role: 'assistant', content: resposta.content },
          {
            role: 'user',
            content: chamadas.map((c) => ({
              type: 'tool_result',
              tool_use_id: c.id,
              content: 'Equipe avisada. Agora escreva a mensagem para o cliente, se o roteiro pedir uma.',
            })),
          },
        );
      }
    } catch (erro) {
      // O cliente não pode ficar sem resposta em silêncio: a conversa vai para a equipe com o motivo.
      console.error(`Falha ao responder ${telefone}:`, erro);
      dados.chamarEquipe(telefone, `A IA não conseguiu responder (${erro.message}). Atenda manualmente.`, true);
    }
  }

  // Uma fila por cliente: mensagens seguidas do mesmo cliente são respondidas uma de cada vez.
  // shortcut: a fila fica na memória e só vale com um único servidor; troque por uma fila no banco se um dia rodar mais de uma cópia.
  const filas = new Map();
  function agendar(telefone) {
    const vez = (filas.get(telefone) ?? Promise.resolve())
      .then(() => responder(telefone))
      .catch((erro) => console.error(`Falha na fila de ${telefone}:`, erro));
    filas.set(telefone, vez);
    vez.finally(() => filas.get(telefone) === vez && filas.delete(telefone));
    return vez;
  }

  return { agendar };
}
