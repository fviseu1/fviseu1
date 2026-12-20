# Agente de WhatsApp (Cloud API oficial)

Um Cloudflare Worker (sem dependências, chama a API do Claude por HTTP) que recebe as mensagens do WhatsApp pelo webhook oficial da Meta e responde com o Claude.
Plano completo, passo a passo: https://claude.ai/artifact/LiBiugENm2XZKZBS1w39ZJ

## Como funciona

1. A Meta chama `POST /webhook` com cada mensagem recebida. O Worker confere a assinatura e responde `200` na hora.
2. O Worker guarda a mensagem no D1, busca as últimas 20 da conversa e chama o Claude com as instruções de `src/prompt.ts`.
3. A resposta volta pela Graph API (`POST /{phone-number-id}/messages`).
4. Se o cliente pedir uma pessoa, o agente para de responder aquela conversa e avisa você (`OWNER_WHATSAPP`).
   Para devolver a conversa ao agente, mande do seu número: `/retomar 5511999999999`.

O que o agente sabe e como fala fica todo em `src/prompt.ts`. Preencha o bloco do negócio antes de colocar no ar:
a Meta só permite IA a serviço de um negócio (atendimento, agendamento, vendas), não assistente de uso geral.

## Modo de teste e simulação

Toda mensagem passa por `src/gate.ts` antes de qualquer gravação, chamada ao Claude ou envio:

- Só aceita o Phone Number ID de `WHATSAPP_PHONE_ID` e os remetentes de `ALLOWED_SENDERS`.
- Se faltar alguma configuração, ou os IDs não baterem, o evento é ignorado.
- `AGENT_MODE = "simulate"` (padrão): confere assinatura e roteamento e só registra `simulate ok` ou `ignored <motivo>` nos logs. Não grava no D1, não chama o Claude, não envia nem marca como lida.
- `AGENT_MODE = "live"`: funciona de verdade, e exige também `WHATSAPP_TOKEN` e `ANTHROPIC_API_KEY`.

Os logs nunca levam números nem conteúdo de mensagens: só status, códigos de erro e o motivo de ignorar.

## Colocar no ar

```bash
cd whatsapp-agent
npm install
npx wrangler login
# o banco D1 whatsapp_agent já existe na sua conta e o id está no wrangler.toml
npm run db:remote                            # cria as tabelas

npx wrangler secret put WHATSAPP_TOKEN       # token permanente do usuário do sistema
npx wrangler secret put WHATSAPP_PHONE_ID    # Phone number ID (teste ou real)
npx wrangler secret put WHATSAPP_APP_SECRET  # Configurações do app > Básico
npx wrangler secret put WEBHOOK_VERIFY_TOKEN # um texto que você inventa
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put ALLOWED_SENDERS      # números permitidos, só dígitos com DDI, separados por vírgula
npx wrangler secret put OWNER_WHATSAPP       # opcional: seu número, só dígitos com DDI

npm run deploy
```

Depois, no painel da Meta, em **WhatsApp > Configuração**:

- **URL de callback:** `https://whatsapp-agent.<sua-conta>.workers.dev/webhook`
- **Token de verificação:** o mesmo `WEBHOOK_VERIFY_TOKEN`
- Clique em **Verificar e salvar** e assine o campo **messages**.

## Testar localmente

```bash
cp .dev.vars.example .dev.vars   # preencha os valores
npm run db:local
npm run dev
npm test
```

## Limites desta primeira versão

- Lê só texto. Áudio, imagem e documento recebem um pedido para escrever.
- Se o cliente mandar várias mensagens seguidas, cada uma gera uma resposta.
- O aviso para o dono só chega se você tiver mandado mensagem para o número do agente nas últimas 24h (regra da Meta).
- Desde 1º/10/2026 a Meta cobra cada resposta entregue (cerca de US$ 0,0068 no Brasil), além do custo do Claude.
