# Atendimento Drogaria Família

Robô de WhatsApp com IA mais um painel web para os atendentes, tudo num programa só.

- **Robô:** responde os clientes pelo WhatsApp oficial (API da Meta), seguindo o `roteiro.txt`.
- **Painel:** página com senha onde a equipe vê as conversas, responde os clientes e devolve a conversa para a IA.

## Como o atendimento funciona

1. O cliente escreve no WhatsApp e a IA responde sozinha.
2. Quando o roteiro pede a equipe (valores, fraldas e outros produtos, reclamação etc.), a IA avisa o cliente e a conversa aparece em destaque no painel, com um aviso amarelo dizendo o que fazer. A IA fica **pausada** nessa conversa.
3. O atendente responde pelo painel, por exemplo passando os valores.
4. O atendente clica em **Devolver para a IA**, e ela continua de onde ele parou (por exemplo: "Deseja continuar com o pedido…").
5. Pedido fechado e mensagens com a loja fechada também geram aviso no painel, mas a IA continua respondendo.

Se o atendente escrever numa conversa em que a IA está atendendo, ela pausa sozinha nessa conversa. Depois de 12 horas sem mensagens, a conversa recomeça do zero com a IA.

Para mudar o que a IA fala, edite o `roteiro.txt` e reinicie o programa.

## O que é preciso

- **WhatsApp Cloud API** (Meta for Developers): app criado, número da farmácia ligado à API, token permanente, ID do número e a chave secreta do app. Em geral, o número que vai para a API deixa de funcionar no aplicativo WhatsApp Business comum.
- **Chave da API da Anthropic**: crie em console.anthropic.com.
- **Servidor** com Node.js 22.13 ou mais novo, endereço com HTTPS (a Meta exige) e disco que não se apague ao reiniciar (é onde fica o `dados.db`).

## Instalar e ligar

```bash
npm install
```

```bash
cp .env.example .env
```

Preencha o `.env` e depois:

```bash
npm start
```

## Ligar o WhatsApp ao servidor

No painel da Meta (seu app > WhatsApp > Configuração):

- **URL de retorno (webhook):** `https://SEU-ENDERECO/webhook`
- **Token de verificação:** o mesmo valor de `WHATSAPP_VERIFY_TOKEN`
- Assine o campo **messages**.

## Painel da equipe

Abra `https://SEU-ENDERECO/`. O navegador pede usuário e senha: o usuário pode ser qualquer um, e a senha é a do `PAINEL_SENHA`. Funciona no celular também.

## Testes

```bash
npm test
```

## Limites desta versão

- **Áudio e foto:** a IA não ouve áudios nem vê fotos. Ela pede para o cliente escrever.
- **Um servidor só:** a fila de mensagens fica na memória. Não rode duas cópias ao mesmo tempo.
- **24 horas:** a Meta só deixa a farmácia escrever livremente até 24 horas depois da última mensagem do cliente. Depois disso, o envio pelo painel dá erro.
- **Às 8h:** a IA não manda mensagem sozinha na abertura. As conversas da noite ficam com aviso no painel, e a equipe responde.
- **Backup:** faça cópia do `dados.db` de vez em quando.

## Modelo de IA

Usa o Claude Opus 5.5 (`claude-opus-5-5`) com esforço baixo, que é suficiente para conversa. Se o modelo recusar uma mensagem, a API tenta outro modelo automaticamente (fallback). Para trocar o modelo, mude `modelo` em `bot.js`.
