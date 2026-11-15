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
| `src/ai.js` | Ferramentas, prompt e laço do modelo (até 8 rodadas, porque um pedido completo numa mensagem pede até 5 ferramentas em sequência). Com o pedido completo, a resposta é o resumo oficial do código, com revisão automática se o modelo não revisou; inclusões repetidas na mesma mensagem são ignoradas. |
| `src/delivery-zones.js` | Bairros atendidos e taxa de cada um: validação da lista, busca pelo nome (acentos, apelidos, "morro do/da", bairro no meio do endereço) e sugestões quando não acha. |
| `src/delivery-zones-repository.js` | Lê os bairros da tabela `delivery_zones` e troca a lista do runtime; banco vazio, fora do ar ou com linha inválida mantém a lista atual. |
| `scripts/delivery-zones-seed.js` | Gera o SQL inicial dos bairros a partir do arquivo do negócio. |
| `src/review-buttons.js` | Decide quando os botões da revisão saem da mensagem e os remove sem deixar uma falha do Telegram atrapalhar a resposta. |
| `src/conversation.js` | Conversa do cliente sem nada de canal: boas-vindas, cardápio, carrinho, pedidos, confirmação, "Alterar" e mensagem livre ("sim" antes da IA). Devolve `{ text, buttons }`. |
| `src/instagram-channel.js` | Porta interna da vitrine do Instagram (`POST /channels/instagram/messages`, cabeçalho `x-vitrine-secret`) e envio de avisos ao cliente do Instagram pela vitrine (`POST <vitrine>/send`). |
| `src/index.js` | Telegram (comandos do cliente e da equipe, teclado dos botões, atendimento humano) e servidor HTTP com o webhook do Telegram e a porta do Instagram. |
| Herdados sem mudança | `identity.js`, `conversation-history.js`, `plain-text.js`, `handoff*.js`, `supabase-session-store.js`, `webhook-security.js`, `log-safety.js`. |

## 4. Dados

- `conversation_sessions`: estado da conversa por `(business_id, channel, channel_user_id)`: carrinho, revisão pendente, histórico curto e atendimento humano.
- `delivery_zones`: bairros por negócio, com região, apelidos, taxa em centavos e `active`. O bot relê a cada 5 minutos; a taxa fica gravada no carrinho no momento da entrega, então mudar a tabela não altera um pedido já revisado.
- `orders`: número sequencial (`order_number`), itens com preço congelado no momento do pedido, subtotal, taxa e total em centavos (o banco confere `total = subtotal + taxa`), entrega, pagamento, status e `idempotency_key` única por negócio.

## 5. Decisões do MVP

- Pagamento sem integração: dinheiro ou cartão na entrega/retirada, ou Pix manual (chave enviada depois da confirmação; a equipe confere o comprovante).
- Taxa de entrega por bairro (tabela `delivery_zones`), em faixas de distância da pizzaria; sem consulta a mapas. Negócio sem lista de bairros usa a taxa fixa `fulfillment.delivery.fee`.
- Configuração no banco, editada pela pessoa usuária no painel do Supabase (14/11/2026): começa pelos bairros; cardápio e horário seguem no arquivo por enquanto. Uma tela de administração fica para quando houver cliente.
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

### 6.4 Resumo oficial e itens repetidos (14/11/2026)

Primeiro pedido real no Telegram: "grande meia calabresa meia margherita e uma coca 2 litros, entrega na Rua das Acácias, 45, pix". O bot respondeu "Parece que houve um erro ao adicionar os itens", mostrou um resumo com 1 pizza e 1 coca (R$ 76,00) e perguntou se a pessoa confirmava, mas sem botões. No banco, o carrinho tinha 2 pizzas e 2 cocas, e não havia revisão pendente: o modelo repetiu as inclusões, nunca chamou `revisar_pedido` e escreveu o resumo por conta própria. Nada errado podia ser confirmado (sem revisão não há botão, e um "sim" sem revisão vai para a IA), mas o cliente via um pedido diferente do carrinho.

Correções em `ai.js`:

1. **Resumo oficial.** Quando há revisão, a resposta ao cliente é o resumo calculado pelo código (`cartSummary`) mais um rodapé fixo; o texto do modelo é descartado. Os botões confirmam exatamente o que foi mostrado.
2. **Revisão automática.** Se o carrinho mudou no turno e o modelo não revisou, o código chama `orderService.review` no fim do turno. Com o pedido completo, saem o resumo e os botões; se falta algo, fica a resposta do modelo, sem botões.
3. **Inclusão repetida.** A mesma chamada de `adicionar_pizza` ou `adicionar_item`, com os mesmos argumentos, na mesma mensagem, é ignorada e devolve `duplicate: true`. Para mais de uma unidade, o modelo usa `quantidade` ou `alterar_quantidade`.
4. **Log por ferramenta.** Cada chamada registra nome e resultado (`ok`, `falhou (...)` ou `repetida, ignorada`), sem os argumentos, que podem ter endereço.
5. **Prompt.** O modelo não escreve o resumo nem pergunta se a pessoa confirma, e não repete ferramenta que já deu ok.

Testes: o incidente foi reproduzido com um modelo roteirizado, mais o caso de carrinho incompleto (sem botões). As quatro proteções foram removidas uma a uma, e cada remoção derrubou ao menos um teste. 72 testes.

### 6.5 Teste de ponta a ponta (14/11/2026)

Com a versão d07ff1e no ar, pelo Telegram Web, como cliente e equipe ao mesmo tempo (o ID da pessoa usuária está em `TELEGRAM_STAFF_IDS`):

1. `/limpar` e a mesma mensagem do incidente: o bot respondeu com o resumo oficial (1 pizza grande meia calabresa / meia margherita, R$ 54,00; 1 Coca-Cola 2 L, R$ 14,00; taxa R$ 8,00; total R$ 76,00) e os botões.
2. "Confirmar pedido": pedido #1 gravado, com a chave Pix e as instruções; o aviso "Novo pedido #1" chegou para a equipe.
3. Segundo toque no mesmo botão: "Não há pedido aguardando confirmação", sem pedido duplicado.
4. `/status 1 preparo`: o cliente recebeu "Seu pedido #1 está em preparo!" e a equipe, "Cliente avisado".
5. `/meuspedidos`: "#1 · Em preparo · R$ 76,00".

Observação: os botões continuam visíveis depois da confirmação (tocar de novo não faz nada). Corrigido em 6.6.

### 6.6 Botões somem depois de usados e CI (14/11/2026)

1. **Botões.** Depois de um toque em "Confirmar pedido" que grava o pedido, ou que encontra a revisão já usada, antiga ou com o carrinho incompleto, o bot tira os botões da mensagem (`editMessageReplyMarkup`). "Alterar" também tira. Os botões ficam se o pedido ainda está sendo registrado (`busy`) ou se a gravação falhou, para a pessoa poder tentar de novo. Uma falha ao editar a mensagem (mensagem antiga demais, já sem botões) só vai para o log e não muda a resposta. Quando a pessoa confirma digitando "sim", a mensagem com os botões não é editada (o bot não guarda o ID dela); um toque posterior responde "Não há pedido aguardando confirmação" e aí os botões somem. 4 testes novos, 76 no total.
2. **CI.** `.github/workflows/test.yml` roda `node --check src/index.js` e `npm test` em Node 22 e 24, a cada push no `main` e a cada PR. Como o token do `gh` não tem o escopo `workflow`, o arquivo foi criado pelo site do GitHub, num PR próprio.

### 6.7 Teste dos botões: troco, confirmação inventada e token no log (14/11/2026)

Com a versão d858e5b no ar, o pedido "uma pizza média de calabresa, retirada, pago em dinheiro sem troco" mostrou três problemas:

1. **Troco.** O modelo mandou `troco_para: 0`, e `setPayment` recusou ("Informe o valor para troco"). Agora 0 vale como "sem troco", igual a não informar; valor negativo continua recusado.
2. **Confirmação sem revisão.** Na mensagem seguinte ("não preciso de troco"), o modelo não chamou nenhuma ferramenta. Escreveu "Pagamento: Dinheiro (valor exato)" e "Toque em Confirmar pedido", mas o pagamento não estava no carrinho e não havia revisão nem botões. Nada errado podia ser gravado, mas o cliente via um pedido que não existia. Agora, quando o texto do modelo pede confirmação (`ASKS_CONFIRMATION` em `ai.js`), o código decide:
   - revisão anterior ainda válida (mesmo carrinho): mostra de novo o resumo oficial com a mesma chave, e os botões antigos continuam valendo;
   - carrinho completo sem revisão: revisa e mostra o resumo oficial com botões;
   - carrinho incompleto: troca o texto por "Ainda falta para fechar o pedido:" e a lista do que falta, sem botões.

   O prompt ganhou a regra de só dizer que algo mudou depois que a ferramenta der ok.
3. **Token do bot no log.** No deploy, o `setWebhook` deu `ETIMEDOUT` (a rede oscilou; o webhook anterior continuou valendo). O `FetchError` traz a URL da chamada, e a URL da API do Telegram contém o token do bot. `safeError` copiava `message` e `stack` sem filtro, e o token apareceu no log do Render. Agora todo texto registrado passa por `redactSecrets`, que troca `bot<números>:<token>` por `bot<token>`; `safeError` também segue `cause`, além de `error`. **O token exposto precisa ser trocado no BotFather** e atualizado no Render. O `barbearia-chatbot` tem o mesmo `safeError` e recebe a mesma correção.

Testes: 8 novos (82 no total), incluindo a repetição do incidente. As seis proteções novas foram retiradas uma a uma, e cada retirada derrubou ao menos um teste.

### 6.8 Taxa de entrega por bairro (14/11/2026)

A pessoa usuária pediu taxa por bairro em Santos, com a pizzaria no Campo Grande, começando em R$ 5 e subindo com a distância, mais R$ 2 nos morros. A configuração fica no banco, editada por ela no painel do Supabase.

- **Lista:** os 53 bairros da área insular do Decreto nº 9.653/2022 (Prefeituras Regionais de Santos), sem as áreas do porto. A Área Continental fica fora (não entregamos).
- **Faixas:** distância em linha reta do Campo Grande até cada bairro, com coordenadas do OpenStreetMap (Nominatim): até 1,5 km R$ 5; até 2,5 km R$ 7; até 3,5 km R$ 9; até 5 km R$ 11; acima R$ 13. Morros: R$ 2 a mais que a faixa. Quatro bairros não foram achados no mapa (Vila Hayden, Vila Haddad, Morro Embaré, Morro Pacheco) e entraram pela faixa dos vizinhos.
- **Busca:** ignora acento, maiúsculas e "do/da/de"; aceita apelidos ("Vila Matias", "Nova Cintra"); acha o bairro no meio do endereço, preferindo o nome mais longo ("Morro do Saboó" não vira "Saboó"). Sem acerto, sugere nomes parecidos sem considerar palavras comuns como "Vila" e "Morro".
- **Fluxo:** `definir_entrega` recebe `bairro`; sem bairro ou fora da lista, a entrega é recusada com a explicação. A nova ferramenta `consultar_taxa_entrega` responde "quanto é a entrega no Gonzaga?" sem mexer no pedido. A taxa fica gravada no carrinho (`feeCents`); carrinho antigo, com entrega sem bairro, pede o bairro antes de fechar.
- **Banco:** tabela `delivery_zones` no `schema.sql` e lista inicial em `supabase/seed-delivery-zones-pizzaria-bella.sql`. O servidor lê na partida e a cada 5 minutos; se o banco estiver vazio, fora do ar ou com linha inválida, mantém a lista do arquivo (ou a última boa).
- **Também:** o pagamento aparece como "na retirada" quando a pessoa vai buscar (antes dizia "Dinheiro na entrega" num pedido de retirada); o endereço de retirada do exemplo passou para o Campo Grande; o prompt reforça que a IA chama as ferramentas na mesma resposta em vez de dizer "um momento" (visto no teste das 12:59).

Testes: 14 novos (96 no total). As proteções novas foram retiradas uma a uma, e cada retirada derrubou ao menos um teste; um filtro redundante foi removido por isso.

### 6.9 Canal Instagram pela vitrine (14/11/2026)

A pessoa usuária quer uma conta do Instagram que apresente os dois agentes (repositório `vitrine-instagram`); no Telegram, cada agente segue com o próprio bot. O Meta entrega as mensagens da conta a um único webhook, o da vitrine, que repassa a conversa ao agente escolhido.

- **Núcleo sem canal (`conversation.js`):** o que antes estava nos handlers do Telegram virou funções que recebem identidade e texto e devolvem `{ text, buttons: [{ title, payload }] }`. O Telegram só traduz para `ctx.reply` e teclado; as regras não mudaram ("sim" e botão decididos pelo código, antes da IA).
- **Porta do Instagram (`instagram-channel.js`):** `POST /channels/instagram/messages` com `x-vitrine-secret` (`VITRINE_AGENT_SECRET`, 24+ caracteres; sem ele, recusa tudo). Identidade `instagram` + ID do Instagram; os botões chegam como `payload` (`order:confirm:<chave>`, `order:edit`). Sem comandos de barra no Instagram, a mensagem inteira "cardápio", "carrinho", "meus pedidos" ou "limpar" vale como comando. Segunda trava contra reenvio pelo ID da mensagem.
- **Atendimento humano:** pelo Instagram, "humano" orienta a usar "Trocar agente" → "Falar conosco" da vitrine, que deixa a conversa para a equipe na caixa de entrada da conta. O `/responder` da equipe continua só no Telegram.
- **Avisos de status:** pedido feito pelo Instagram recebe o aviso pela vitrine (`VITRINE_URL/send`). O Instagram só entrega até 24 horas depois da última mensagem do cliente; fora disso, a equipe vê "Não consegui avisar o cliente".

Testes: 12 novos (108 no total). Oito proteções foram retiradas uma a uma, e cada retirada derrubou ao menos um teste. Nessa checagem, a porta travava (sem responder) quando o segredo não estava configurado e a comparação lançava erro; agora todo erro inesperado vira 500, e a vitrine nunca fica esperando.

### 6.10 Teste dos bairros e conversa antiga reaproveitada (14/11/2026)

- **Teste dos bairros (14:40, Telegram):** Morro da Nova Cintra cobrou R$ 9 (total R$ 61) com os botões; "Alterar" tirou os botões; Guarujá foi recusado por estar fora da área.
- **Problema (depois do deploy do PR #9, Telegram):** a pessoa usuária voltou ao bot sem `/start`, pediu uma média de Chocolate com Morango, uma Coca e "entrega no Boqueirão". A revisão trouxe também uma Grande Calabresa, o endereço "Rua Um, 10" e o Pix, que vinham do carrinho e do histórico de um teste anterior; a IA não perguntou endereço nem pagamento e o pedido #2 foi gravado assim. Causa: a sessão nunca expirava, então carrinho, revisão pendente e histórico ficavam guardados por tempo indeterminado.
- **Correção (`session-expiry.js`):** na leitura, sessão parada há mais de 3 horas volta ao começo e guarda só o nome do cliente. Atendimento humano em andamento não expira. Vale para Telegram e Instagram, inclusive na leitura feita pelo atendimento humano.
- O pedido #2 é de teste; pode ser encerrado com `/status 2 cancelado`.

Testes: 5 novos (113 no total).

### 6.11 Primeiro pedido pelo Instagram e comandos sem barra (15/11/2026)

- **Teste ponta a ponta:** em 15/11, por volta das 10:45, a pessoa usuária fez o pedido #3 pelo Direct do @ia_paranegocio, passando por Vitrine → Vendas → pedido → "Confirmar pedido". O pedido foi gravado com canal `instagram` e a equipe foi avisada. Antes disso, as falhas eram do serviço dormindo no Render (livro da vitrine, 5.4 e 5.5).
- **Ajuste:** as respostas do núcleo citavam `/meuspedidos` e `/humano`, que são comandos do Telegram. No Instagram, `forInstagram` troca esses trechos por "meus pedidos" e "humano", que funcionam digitados. Vale para as respostas da porta e para os avisos de status enviados pela vitrine.

Testes: 1 novo (114 no total).

### 6.12 Aviso de status pelo Instagram (15/11/2026)

- `/status 3 preparo` respondeu "Não consegui avisar o cliente" porque faltava `VITRINE_URL` no Render. O Claude acrescentou a variável com `https://vitrine-instagram.onrender.com`.
- `createVitrineSender` agora acorda a vitrine pelo Supabase (`wake_agent('vitrine')`) quando recebe 502/503/504 do Render ou erro de rede, e repete o envio por até 75 s. O 502 da própria vitrine, quando o Instagram recusa, vem com JSON `{ error }` e é definitivo. Detalhes no livro da vitrine, 5.5 e 5.7.

Testes: 1 novo (115 no total).

### 6.13 Comando colado como código e aviso de status confirmado (15/11/2026)

- **Sintoma:** às 11:25, `/status 3 saiu` não teve resposta nenhuma. O pedido continuou "em preparo" e não houve erro no log.
- **Causa:** o comando foi copiado de um bloco de código e chegou em formato monoespaçado. Nesse formato o Telegram não marca o texto como comando (`bot_command`), e o grammY ignora a mensagem; o tratador de texto também a descarta por começar com `/`.
- **Correção:** o middleware `restoreCommandEntities` (`src/command-entities.js`) recoloca a marca de comando quando o texto começa com `/comando`.
- **Teste às 15:16:** o mesmo comando digitado normalmente respondeu "Pedido #3: Saiu para entrega. Cliente avisado." e o Direct do Instagram recebeu "Seu pedido #3 saiu para entrega! 🛵". A vitrine estava dormindo e foi acordada pelo Supabase. O aviso de status pelo Instagram funciona de ponta a ponta.

Testes: 5 novos (120 no total).
