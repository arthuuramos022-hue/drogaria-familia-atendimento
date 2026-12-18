# Atendimento Drogaria Família

Site de atendimento pelo WhatsApp, em que a equipe conversa com os clientes e a IA ajuda sugerindo as mensagens.

- **Painel (o site):** página com senha onde a equipe vê as conversas do WhatsApp oficial (API da Meta) e responde os clientes.
- **IA de apoio:** no botão **Sugerir com IA**, ela escreve a próxima mensagem seguindo o `roteiro.txt`. A IA nunca fala com o cliente sozinha.

## Como o atendimento funciona

1. O cliente escreve no WhatsApp e a conversa aparece no painel como **Aguardando resposta**, no topo da lista. Áudios tocam no próprio painel; fotos, vídeos e figurinhas aparecem na conversa; documentos abrem com um clique; localização abre no mapa.
2. O atendente abre a conversa e responde. Se quiser ajuda, clica em **Sugerir com IA**: o texto sugerido aparece no campo de mensagem.
3. O atendente revisa, completa o que faltar (por exemplo os valores, que a IA deixa como `R$ ___`) e clica em **Enviar**. Quando o texto veio da sugestão, a caixinha **Enviar com a tag [IA]** fica marcada sozinha, e o cliente recebe a mensagem com **[IA]** em negrito no começo. Assim ele sabe o que foi escrito com a IA e o que foi escrito por uma pessoa. Se o atendente reescrever a mensagem por conta própria, é só desmarcar.
4. Com a loja fechada (antes das 8h e depois das 22h20), o sistema responde sozinho, uma vez por conversa, que a loja está fechada e que em emergência o cliente deve ligar para o SAMU (192). Essa é a única mensagem automática: ela também vai com a tag **[IA]** e não é enviada se o cliente já mandou a localização.

Para mudar o jeito como a IA sugere, edite o `roteiro.txt` e reinicie o programa. O texto da mensagem de loja fechada fica em `ia.js`.

## Megabrain

Cada mensagem que a equipe envia fica guardada na megabrain, junto com o que o cliente tinha perguntado. Quando alguém pede uma sugestão, a IA recebe as respostas da equipe para perguntas parecidas e escreve do mesmo jeito. Quanto mais a equipe atende, mais a sugestão fica parecida com a equipe. O total aparece no topo do painel.

- A IA não copia nomes, endereços ou telefones de outros clientes, e continua deixando os preços em branco (`R$ ___`), porque preço muda.
- Uma resposta errada enviada ao cliente também entra na megabrain. Por enquanto, para apagar uma, é preciso mexer no banco (`dados.db`).

O painel foi feito para computador. Áudios do WhatsApp tocam no Chrome e no Edge; no Safari podem não tocar.

## Colocar no ar (passo a passo)

Faça na ordem. As chaves vão só no Render: nunca mande nenhuma delas por chat ou e-mail.

### 1. Chave da IA (Anthropic)

Em [console.anthropic.com](https://console.anthropic.com), entre (ou crie a conta), coloque crédito em **Billing** e crie uma chave em **API Keys**. Guarde: ela começa com `sk-ant-`.

### 2. WhatsApp oficial (Meta)

1. Em [developers.facebook.com](https://developers.facebook.com), crie um app do tipo **Empresa (Business)** e adicione o produto **WhatsApp**.
2. Em **WhatsApp > Configuração da API**, a Meta dá um **número de teste** grátis. Use ele primeiro: cadastre ali o seu celular como destinatário de teste. Anote o **ID do número de telefone** (Phone number ID).
3. Crie um **token permanente**: em [business.facebook.com](https://business.facebook.com) > Configurações do negócio > **Usuários do sistema** > adicionar um usuário administrador > **Gerar token**, escolhendo o app e as permissões `whatsapp_business_messaging` e `whatsapp_business_management`. O token temporário da tela de configuração vence em 24 horas: não use ele.
4. Em **Configurações do app > Básico**, copie a **Chave secreta do app** (App Secret).

Os nomes dos menus da Meta mudam às vezes; se algum não bater, procure pelo nome em inglês.

### 3. Servidor (Render)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/arthuuramos022-hue/drogaria-familia-atendimento)

1. Clique no botão acima e entre no Render com a sua conta do GitHub.
2. O Render lê o arquivo `render.yaml` e pede quatro valores: `ANTHROPIC_API_KEY` (passo 1), `WHATSAPP_TOKEN` (token permanente), `WHATSAPP_PHONE_ID` (ID do número) e `WHATSAPP_APP_SECRET` (chave secreta do app).
3. Confirme. O plano é o **Starter** com 1 GB de disco (cerca de US$ 7,25 por mês), porque o plano grátis não guarda o banco de dados entre reinícios.
4. Quando terminar, o site fica em um endereço como `https://drogaria-familia-atendimento.onrender.com`. Na aba **Environment** do serviço estão a `PAINEL_SENHA` e o `WHATSAPP_VERIFY_TOKEN`, que o Render gerou sozinho. Você pode trocar a senha do painel ali, por uma de pelo menos 12 caracteres.

### 4. Ligar o WhatsApp ao site

No app da Meta, em **WhatsApp > Configuração** (Configuration):

- **URL de retorno (Callback URL):** `https://SEU-ENDERECO.onrender.com/webhook`
- **Token de verificação (Verify token):** o `WHATSAPP_VERIFY_TOKEN` da aba Environment do Render
- Em **Campos do webhook**, assine **messages**.

### 5. Testar

Mande uma mensagem do seu celular para o número de teste da Meta. Ela deve aparecer no painel em poucos segundos. Responda pelo painel e confira no celular.

### 6. Trocar para o número da farmácia

Com tudo funcionando, adicione o número real em **WhatsApp > Configuração da API**, troque o `WHATSAPP_PHONE_ID` no Render pelo ID do número real, e a Meta pede a verificação da empresa. Atenção: em geral, o número que vai para a API oficial deixa de funcionar no aplicativo WhatsApp Business comum. Confira isso com a Meta antes de mudar.

## Rodar no próprio computador (para testes)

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

Precisa do Node.js 22.13 ou mais novo. Sem um endereço HTTPS público, a Meta não consegue entregar as mensagens, então assim só dá para ver o painel.

## Painel da equipe

Abra o endereço do site. O navegador pede usuário e senha: o usuário pode ser qualquer um, e a senha é a do `PAINEL_SENHA`. Feito para computador.

## Testes

```bash
npm test
```

## Limites desta versão

- **Mídia só chega do cliente:** o atendente responde com texto; o painel ainda não envia fotos nem áudios.
- **IA e mídia:** a IA não ouve áudios nem vê fotos. Ela sabe que o cliente mandou, e o atendente vê ou ouve no painel.
- **24 horas:** a Meta só deixa a farmácia escrever livremente até 24 horas depois da última mensagem do cliente. Depois disso, o envio pelo painel dá erro.
- **Às 8h:** ninguém manda mensagem sozinho na abertura. As conversas da noite ficam como "Aguardando resposta" no topo da lista.
- **Backup:** faça cópia do `dados.db` de vez em quando. As fotos e os áudios também ficam nele, então ele cresce com o tempo.

## Modelo de IA

Usa o Claude Opus 5.5 (`claude-opus-5-5`) com esforço baixo, que é suficiente para sugerir mensagens. A IA só é chamada quando alguém clica em **Sugerir com IA**, então o custo depende de quantas sugestões a equipe pede. Se o modelo recusar um pedido, a API tenta outro modelo automaticamente (fallback). Para trocar o modelo, mude `modelo` em `ia.js`.
