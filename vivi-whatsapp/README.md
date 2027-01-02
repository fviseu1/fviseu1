# Vivi no WhatsApp (linha Claro)

A Vivi roda como um "aparelho conectado" da linha Claro (+55 11 92750-4724), igual ao WhatsApp Web.
Ela responde nos grupos só quando alguém chama ("Vivi, ..." ou @Vivi, ou responde uma mensagem dela),
registra as operações da simulação de trading com a cotação do momento, e manda mensagem para outros
números só quando o dono pede no privado.

> Atenção: é uma conexão **não oficial** (biblioteca Baileys). O WhatsApp pode banir a linha.
> Por isso a linha é separada do seu número pessoal, e a Vivi tem limites de envio.

## Passo a passo (sem precisar programar)

### 1. Preparar a linha Claro (no celular)
1. Instale o **WhatsApp Business** num celular com o eSIM da Claro e ative com o número 11 92750-4724.
2. Coloque nome "Vivi" e uma foto. Use normalmente por alguns dias (conversas reais, sem spam).
3. Adicione a Vivi nos grupos (amigos e família).

### 2. Criar o servidor no Railway (fica ligado 24h, ~US$ 5/mês)
1. Entre em https://railway.com e faça login com o GitHub.
2. **New Project → Deploy from GitHub repo** → escolha `fviseu1/fviseu1`.
3. No serviço criado: **Settings → Source → Root Directory** = `vivi-whatsapp`.
4. **Settings → Volumes → Add Volume**, caminho `/data` (é onde fica o login do WhatsApp e o histórico).

### 3. Colocar as configurações (aba **Variables** do serviço)
Digite direto no Railway. Nunca mande chaves no chat.

| Nome | Valor |
|---|---|
| `AGENT_MODE` | `simulate` (no começo) |
| `VIVI_PHONE_NUMBER` | `5511927504724` |
| `OWNER_NUMBERS` | seu WhatsApp pessoal, só números com 55 (ex.: `5511999998888`) |
| `ALLOWED_SENDERS` | quem pode falar com a Vivi no privado (você), separados por vírgula |
| `PEOPLE` | outras pessoas liberadas no privado, ex.: `Camila=5511999998888;Gustavo=5511777776666`. Só vale com `PRIVATE_CHATS` em `on` ou `all`. Cada uma tem conversa e notas próprias e não acessa a liga. Para poder pedir envios, o número também precisa estar em `OWNER_NUMBERS` |
| `ALLOWED_GROUPS` | deixe vazio por enquanto (passo 5) |
| `ANTHROPIC_API_KEY` | sua chave da Anthropic (console.anthropic.com → API keys) |
| `SEND_API_TOKEN` | opcional, só para o Instinct pedir envios; uma senha longa (24+ caracteres) |

### 4. Conectar a Vivi no WhatsApp
1. No Railway, abra **Deployments → View logs**.
2. Procure a linha `CÓDIGO DE PAREAMENTO: XXXX-XXXX`.
3. No celular da linha Claro: WhatsApp Business → **⋮ → Aparelhos conectados → Conectar aparelho →
   Conectar com número de telefone**, e digite o código. (O código vale poucos minutos; se vencer,
   clique em **Restart** no Railway para gerar outro.)
4. O log mostra `conectado (modo simulate)`.

### 5. Escolher os grupos
1. Logo depois de conectar, o log lista os grupos: `grupo: Nome do grupo -> 1203...@g.us`.
2. Copie os ids dos grupos onde a Vivi deve responder para `ALLOWED_GROUPS`, separados por vírgula.
3. O Railway reinicia sozinho (não precisa parear de novo).

### 6. Testar no modo simulação
Mande no grupo: `Vivi, quero comprar 100 dólares`. No log deve aparecer `simulate ok group`.
Nesse modo ela **não responde, não chama a Anthropic e não grava nada**. Serve para conferir que só
reage quando é chamada, e só nos grupos permitidos.

### 7. Ligar de verdade
Troque `AGENT_MODE` para `live`. Agora ela responde. Exemplos:
- Grupo dos amigos: "Vivi, compra 1000 dólares pro João", "Vivi, como está a carteira?", "Vivi, cotação do euro".
- Grupo da família: "Vivi, qual a capital da Austrália?"
- No seu privado: "Vivi, manda pra 5511988887777: chego às 8".

Para o Instinct pedir envios (opcional):
```
POST https://SEU-SERVICO.up.railway.app/send
Authorization: Bearer <SEND_API_TOKEN>
{"to": "5511988887777", "text": "mensagem"}
```
(Em Settings → Networking → Generate Domain você cria esse endereço.)

## Liga VEFT Investing (paper trading)
- Variáveis: `TRADING_GROUP` (id do grupo, `...@g.us`), `PARTICIPANTS` (padrão
  `Felipe Viseu;Ed Safdie;Felipe Rosset;Tom Barbosa`; dá para pôr o número de cada um:
  `Felipe Viseu:5511999999999;...`), `INITIAL_CASH` (padrão 1000000).
- Trade: alguém pede ("Vivi, compra 100 NVDA"), ela cota de verdade (Yahoo Finance), mostra o preço e só
  registra depois do "sim" da mesma pessoa (vale 15 min). Sem venda a descoberto, ações inteiras.
- Rotinas (Brasília): update de mercado seg a sex 9h, 12h e 16h; ranking + link do dashboard seg a sex 19h;
  agenda de balanços e dados econômicos segunda 8h. Só saem em `live` e com `TRADING_GROUP`.
- Dashboard público, só leitura: a raiz do domínio do Railway (Settings → Networking → Generate Domain).

## Pedidos do Instinct pelo WhatsApp
> **Desligado por padrão.** Em 31/12/2026 o WhatsApp removeu a Vivi dos aparelhos conectados ("device_removed") um segundo
> depois de ela escrever no privado. Sem `PRIVATE_CHATS`, ela só funciona em grupos. `on` liga o privado só
> para quem está nas listas; `all` liga para qualquer pessoa. O risco de cair de novo, ou de bloquearem o número, continua.

- `INSTINCT_NUMBERS`: número do Instinct que escreve no privado da Vivi (só dígitos, com DDI). Vazio desliga o canal.
- Ele manda `PEDIDO PARA VIVI` com número, nome, objetivo e detalhes. A Vivi escreve ao contato sem pedir aprovação,
  conversa até resolver e devolve ao Instinct "Objetivo cumprido" ou "não cumprido", com o resumo.
- Se ele estiver segurando um pedido até a Vivi escrever, ponha um valor novo em `INSTINCT_HELLO_ID`: ela manda um "ok" uma vez.
- O Felipe também pode pedir direto no privado ("reserva no restaurante X, sábado 20h, 4 pessoas"): o resultado volta para ele.
- Ela resolve sozinha: procura o WhatsApp oficial do restaurante se faltar e aceita até 30 min de diferença sem custo.
  Sinal, pagamento, dado pessoal ou outro dia: pergunta a quem pediu.
- Quem controla esse número manda mensagens em nome do Felipe. Libere só o Instinct.
- O contato nunca dá ordens: ao ler a resposta dele, a Vivi só pode responder a ele, perguntar ao Instinct ou encerrar.
- Limites: 15 mensagens por pedido, 10 respostas de conversa por hora ao Instinct (evita laço entre robôs) e o teto diário
  de contatos novos. Sem resposta em 4 h, avisa; depois de mais 48 h, encerra.
- Se o contato for o próprio Felipe, as respostas dele contam para o pedido, menos as que começam com "Vivi".

## Qualquer pessoa no privado (`PRIVATE_CHATS=all`)
- A Vivi responde a quem escrever, como assistente virtual do Felipe. Essas pessoas não veem a liga, não pedem envios e não ficam sabendo nada dele.
- Na dúvida, ela pergunta no WhatsApp do primeiro número de `OWNER_NUMBERS`: "Recebi esta mensagem de Fulano. É pra responder?".
  Ele responde sim, não ou o que dizer. A pergunta vale 48 h.
- Propaganda, códigos de acesso e mensagens automáticas ficam sem resposta.
- Limites: 15 respostas por hora por pessoa, 40 por hora e 150 por dia no total, 15 perguntas por dia ao Felipe.

## Quando o WhatsApp restringe a conta
Ao conectar, a Vivi consulta se há restrição. Enquanto houver, ela só responde a quem já escreveu para ela; pedidos para contato novo
ficam guardados e saem quando liberar, das 8h à meia-noite, com 30 minutos entre um e outro.
`ERRANDS_ID` + `ERRANDS` (JSON) registram pedidos completos pela configuração, uma vez por id. Se ela for removida durante uma restrição, passa a guardar todo o privado
(até 24 h) nas próximas. Os grupos seguem normais.
Se alguém escrever ao contato à mão, pelo celular da Vivi, ela não manda de novo: acompanha a resposta e devolve o resultado a quem pediu.

## Contatos novos (`NEW_CONTACTS`)
Em 31/12/2026 a Vivi foi removida duas vezes segundos depois de escrever a quem nunca tinha escrito para ela (16:45 e 22:51).
Por isso ela só procura contato novo com `NEW_CONTACTS=on`. Sem isso, avisa quem pediu que não enviou. Responder continua funcionando.
Em 02/01/2027 o Felipe escolheu ligar, sabendo que ela pode cair. Ela espera 30 minutos entre um contato novo e outro.

## Limites de segurança
- Grupos fora de `ALLOWED_GROUPS` são ignorados. Privados fora de `ALLOWED_SENDERS` e `PEOPLE` também, a não ser com `PRIVATE_CHATS=all`.
- No máximo 60 respostas por hora e 20 mensagens por dia para outros números (`MAX_OUTBOUND_PER_DAY`).
- Só os números em `OWNER_NUMBERS` e `INSTINCT_NUMBERS` podem pedir envio para outros números.
- A simulação de trading é de brincadeira: nada de dinheiro real.
- Os logs não mostram conteúdo das mensagens nem números. Exceção: mensagem de número não liberado que
  parece vir do Instinct ("PEDIDO PARA VIVI" ou perfil "Instinct") registra o número, para saber qual liberar em `INSTINCT_NUMBERS`.

## Para desenvolvedores
```
npm install
npm test          # testes
npm run typecheck
npm start         # precisa das variáveis acima
```
Cotações: AwesomeAPI (economia.awesomeapi.com.br), com reserva no PTAX do Banco Central para dólar.
