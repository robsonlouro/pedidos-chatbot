# Pedidos chatbot

Agente de vendas por chat: o cliente monta o pedido conversando no Telegram, o bot calcula o total, pede confirmação e envia o pedido para a equipe. O exemplo configurado é a **Pizzaria Bella** (`businesses/pizzaria-bella.v1.json`).

Projeto irmão do `barbearia-chatbot` (agente de agendamento), com a mesma base: webhook protegido, sessões no Supabase por negócio e canal, IA com ferramentas e atendimento humano. Os dois são independentes: repositório, bot, banco e serviço próprios.

## Fluxo do cliente

1. `/start` ou qualquer mensagem: "uma grande meia calabresa meia margherita e uma coca".
2. A IA monta o carrinho com as ferramentas (`adicionar_pizza`, `adicionar_item`, `definir_entrega`, `definir_pagamento`...). Preços e totais são calculados pelo código, em centavos.
3. Com o pedido completo, o bot mostra o resumo oficial, calculado pelo código (nunca o texto da IA), com os botões **Confirmar pedido** e **Alterar**, que somem da mensagem depois de usados. Se a IA esquecer de chamar `revisar_pedido`, o código revisa sozinho.
4. O pedido só é gravado quando o cliente toca em **Confirmar pedido** ou responde "sim" à revisão. Essa decisão é do código, antes da IA; nenhuma ferramenta da IA grava pedidos.
5. A equipe recebe o pedido no Telegram e muda o status; o cliente é avisado a cada mudança.

Comandos do cliente: `/cardapio`, `/carrinho`, `/meuspedidos`, `/limpar` (ou `/cancelar`) e `/humano`.

Comandos da equipe (IDs em `TELEGRAM_STAFF_IDS`): `/pedidos` (em aberto), `/status NÚMERO preparo|saiu|pronto|entregue|cancelado`, `/responder CHAT_ID mensagem` e `/retomar CHAT_ID`.

## Regras de negócio

- **Meia a meia:** até `maxFlavorsPerPizza` sabores, cobrado pelo sabor mais caro.
- **Entrega ou retirada:** entrega exige endereço e bairro e soma a taxa do bairro (tabela `delivery_zones`); fora da lista de bairros, não entregamos. Retirada não tem taxa. Negócio sem lista de bairros usa a taxa fixa `fulfillment.delivery.fee`.
- **Pedido mínimo:** sobre o subtotal, sem a taxa.
- **Pagamento:** dinheiro (com troco) ou cartão na entrega/retirada, ou Pix com a chave enviada depois da confirmação.
- **Horário:** fora do horário, o bot conversa, mas não fecha pedidos. Horários que passam da meia-noite são aceitos, e abertura igual ao fechamento (ex.: `00:00` às `00:00`) significa aberto 24 horas. O exemplo está 24 horas aberto para testes; ajuste antes de usar com clientes.
- **Confirmação segura:** a confirmação vale só para o carrinho revisado. Qualquer mudança derruba a revisão; botões antigos não confirmam revisões novas; toques duplos e retentativas não duplicam o pedido (chave idempotente única no banco).

## Executar

```bash
npm install
cp .env.example .env   # preencha as variáveis
npm test
npm run dev
```

Em modo webhook (`POLLING=false`, padrão no Render), `TELEGRAM_WEBHOOK_SECRET` é obrigatório: 24+ caracteres entre letras, números, `_` e `-`. Gere com `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`.

## Supabase

Crie um projeto, abra o SQL Editor, **cole o conteúdo** de `supabase/schema.sql` (não o caminho) e execute. Depois, cole e execute `supabase/seed-delivery-zones-pizzaria-bella.sql` (bairros e taxas). As taxas são editadas no Table Editor, tabela `delivery_zones` (`fee_cents` em centavos; `active = false` para parar de entregar num bairro); o bot relê a cada 5 minutos. No Render, configure `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` como **Environment Variables**, não Secret Files: sem elas, sessões e pedidos ficam só na memória do processo e somem a cada deploy.

Erros comuns na configuração:

- `Invalid path specified in request URL`: o `SUPABASE_URL` tem caminho a mais. Use só `https://<projeto>.supabase.co`, sem `/rest/v1/`.
- `permission denied for table conversation_sessions`: a chave é a pública (`anon` ou `sb_publishable_...`). Use a `service_role` (aba de chaves legadas) ou uma Secret key (`sb_secret_...`).

## Render

Web Service Node, `npm install` e `npm start`. Variáveis: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_STAFF_IDS`, `OPENAI_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`. O webhook é registrado sozinho a cada partida, usando `PUBLIC_URL` ou `RENDER_EXTERNAL_URL`.

Para atender pelo Instagram (vitrine `robsonlouro/vitrine-instagram`): `VITRINE_AGENT_SECRET` (o mesmo da vitrine, 24+ caracteres) e `VITRINE_URL` (endereço da vitrine, para os avisos de status). A vitrine chama `POST /channels/instagram/messages`; no Instagram, "cardápio", "carrinho", "meus pedidos" e "limpar" valem como comandos.

## Outro negócio

Copie `businesses/pizzaria-bella.v1.json`, ajuste cardápio, horários, entrega (com a lista de bairros em `fulfillment.delivery.zones`) e pagamento, gere o SQL dos bairros com `node scripts/delivery-zones-seed.js businesses/<arquivo>.json` e aponte `BUSINESS_CONFIG_PATH` para o arquivo novo. A configuração é validada na partida: preço faltando para um tamanho, ID duplicado ou forma de pagamento desconhecida impedem o bot de subir.

Documentação técnica: `docs/livro-tecnico-agente-pedidos.md`. Para continuar o projeto com uma IA: `docs/prompt-de-continuidade.md`.
