# Livro técnico — agente de pedidos

## 1. Objetivo

Um agente de vendas por chat que recebe pedidos de um negócio (exemplo: pizzaria) e os entrega à equipe. É o segundo agente do projeto, ao lado do agente de agendamento (`barbearia-chatbot`). No futuro, um seletor no Telegram e no Instagram vai deixar a pessoa experimentar um ou outro; por enquanto, cada um tem bot, repositório, banco e serviço próprios.

## 2. Princípios herdados do agente de agendamento

1. **Cálculo no código, conversa no modelo.** Preços, totais, taxa, troco, horário e validações ficam em `cart.js` e `business.js`; o modelo só escolhe itens e conduz a conversa.
2. **Ação irreversível só com confirmação explícita, decidida pelo código.** O pedido é gravado pelo botão "Confirmar pedido" ou por um "sim" digitado à revisão (`order-service.js`), antes de qualquer IA. A lista de ferramentas da IA não tem nenhuma que grave pedidos (há teste para isso).
3. **A confirmação vale para o que foi revisado.** A revisão guarda uma chave e uma impressão digital do carrinho; mudança no carrinho, botão antigo ou loja fechada invalidam a confirmação.
4. **Sem duplicidade.** A chave da revisão vira `idempotency_key` única por negócio no banco; um trava em memória barra o toque duplo no mesmo processo.
5. **Falhas viram resultado, não queda.** Exceção em ferramenta é registrada com `safeError` e devolvida ao modelo como `systemFailure`, com a instrução de não dizer "um momento" (o bot só fala quando o cliente escreve).
6. **Logs sem segredos e webhook com segredo obrigatório** (`log-safety.js`, `webhook-security.js`).

## 3. Módulos

| Arquivo | Papel |
|---|---|
| `src/business.js` | Valida a configuração do negócio e cria o runtime: busca por apelidos, preços em centavos, meia a meia pelo sabor mais caro, horário (inclusive passando da meia-noite). |
| `src/cart.js` | Funções puras do carrinho: adicionar pizza ou item, mudar quantidade, entrega/retirada, pagamento, total, o que falta para fechar, resumo e impressão digital. |
| `src/order-service.js` | Revisão, confirmação (botão ou texto), gravação idempotente, aviso à equipe, mudança de status e aviso ao cliente. |
| `src/order-repository.js` | Pedidos no Supabase (`orders`) ou em memória. |
| `src/ai.js` | Ferramentas, prompt e laço do modelo (até 8 rodadas, porque um pedido completo numa mensagem pede até 5 ferramentas em sequência). |
| `src/index.js` | Telegram: comandos do cliente e da equipe, botões, atendimento humano e servidor do webhook. |
| Herdados sem mudança | `identity.js`, `conversation-history.js`, `plain-text.js`, `handoff*.js`, `supabase-session-store.js`, `webhook-security.js`, `log-safety.js`. |

## 4. Dados

- `conversation_sessions`: estado da conversa por `(business_id, channel, channel_user_id)`: carrinho, revisão pendente, histórico curto e atendimento humano.
- `orders`: número sequencial (`order_number`), itens com preço congelado no momento do pedido, subtotal, taxa e total em centavos (o banco confere `total = subtotal + taxa`), entrega, pagamento, status e `idempotency_key` única por negócio.

## 5. Decisões do MVP

- Pagamento sem integração: dinheiro ou cartão na entrega/retirada, ou Pix manual (chave enviada depois da confirmação; a equipe confere o comprovante).
- Taxa de entrega fixa; sem cálculo por distância.
- O cliente não cancela sozinho um pedido já enviado; usa `/humano`, e a equipe cancela com `/status N cancelado`.

## 6. Histórico

### 6.1 Criação (13/11/2026)

Projeto criado a partir da base do agente de agendamento, com histórico Git novo. Removidos agenda, Apps Script, aprovação da equipe e cancelamento de horários; escrito o domínio de pedidos. 68 testes (carrinho, serviço de pedidos, repositório, fluxo de IA e os módulos herdados).

Achado durante os testes: com o limite de 5 rodadas do agente de agendamento, uma mensagem com o pedido inteiro terminava em "me enrolei"; o limite passou para 8.

### 6.2 Primeiro deploy (13–14/11/2026)

- Bot `@mvpcomerciobot`, serviço `pedidos-chatbot` no Render (projeto "MVP Comércio") e projeto Supabase `comercio-chatbot`. O plano gratuito não permitia mais projetos, então o antigo `barbearia-chatbot-dev` foi renomeado e reaproveitado: as tabelas da barbearia continuam lá, sem uso, e o esquema de pedidos foi aplicado por cima (`create table if not exists`; a `conversation_sessions` da barbearia tem as mesmas colunas e chave).
- Três falhas de configuração, todas com o bot respondendo "Tive um problema para responder agora":
  1. `Invalid path specified in request URL`: `SUPABASE_URL` com caminho a mais.
  2. `permission denied for table conversation_sessions`: a chave no Render era a pública. A consulta a `pg_class.relacl` mostrou `service_role` com acesso total e `anon` sem acesso, o que isolou a causa.
  3. Por precaução, `schema.sql` agora termina com `grant` explícito para `service_role`, porque projetos novos do Supabase podem não liberar as tabelas para a API.
- Fora do horário (11:00–23:30), o bot responde e avisa que está fechado; a IA nem monta o carrinho.

### 6.3 Aberto 24 horas para testes (14/11/2026)

A pedido da pessoa usuária, o exemplo passou a funcionar da meia-noite à meia-noite (`00:00` às `00:00`), para testar a qualquer hora; o horário real entra quando for para produção. Abertura igual ao fechamento, antes rejeitada na validação, agora significa aberto 24 horas (`closedWeekdays` continua valendo). Os testes de carrinho e de pedidos fixam o próprio horário (11:00–23:30), para não depender do arquivo de exemplo.
