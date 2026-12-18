# Atendimento Drogaria Família

Site de atendimento pelo WhatsApp, em que a equipe conversa com os clientes e a IA ajuda sugerindo as mensagens.

- **Painel (o site):** página com senha onde a equipe vê as conversas do WhatsApp oficial (API da Meta) e responde os clientes.
- **IA de apoio:** no botão **Sugerir com IA**, ela escreve a próxima mensagem seguindo o `roteiro.txt`. A IA nunca fala com o cliente sozinha.

## Como o atendimento funciona

1. O cliente escreve no WhatsApp e a conversa aparece no painel como **Aguardando resposta**, no topo da lista.
2. O atendente abre a conversa e responde. Se quiser ajuda, clica em **Sugerir com IA**: o texto sugerido aparece no campo de mensagem.
3. O atendente revisa, completa o que faltar (por exemplo os valores, que a IA deixa como `R$ ___`) e clica em **Enviar**.
4. Com a loja fechada (antes das 8h e depois das 22h20), o sistema responde sozinho, uma vez por conversa, que a loja está fechada e que em emergência o cliente deve ligar para o SAMU (192). Essa é a única mensagem automática.

Para mudar o jeito como a IA sugere, edite o `roteiro.txt` e reinicie o programa. O texto da mensagem de loja fechada fica em `ia.js`.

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

- **Áudio e foto:** o painel ainda não toca áudios nem mostra fotos. Aparece só um aviso de que o cliente enviou, e o atendente pede para ele escrever.
- **24 horas:** a Meta só deixa a farmácia escrever livremente até 24 horas depois da última mensagem do cliente. Depois disso, o envio pelo painel dá erro.
- **Às 8h:** ninguém manda mensagem sozinho na abertura. As conversas da noite ficam como "Aguardando resposta" no topo da lista.
- **Backup:** faça cópia do `dados.db` de vez em quando.

## Modelo de IA

Usa o Claude Opus 5.5 (`claude-opus-5-5`) com esforço baixo, que é suficiente para sugerir mensagens. A IA só é chamada quando alguém clica em **Sugerir com IA**, então o custo depende de quantas sugestões a equipe pede. Se o modelo recusar um pedido, a API tenta outro modelo automaticamente (fallback). Para trocar o modelo, mude `modelo` em `ia.js`.
