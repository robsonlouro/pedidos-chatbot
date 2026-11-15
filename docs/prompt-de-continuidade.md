# Prompt de continuidade — agente de pedidos

Use este texto para retomar o projeto com uma IA.

## Contexto

- Repositório privado `robsonlouro/pedidos-chatbot`: agente de vendas por chat no Telegram (grammY, OpenAI, Supabase, luxon), Node 22+.
- Exemplo configurado: Pizzaria Bella (`businesses/pizzaria-bella.v1.json`).
- Projeto irmão e independente: `robsonlouro/barbearia-chatbot` (agente de agendamento). Um seletor entre os dois agentes, no Telegram e no Instagram, está planejado para depois.
- Leia `docs/livro-tecnico-agente-pedidos.md` antes de mudar código.

## Regras de trabalho

- Nunca fazer commit direto no `main`: PRs pequenos; quem faz o merge é a pessoa usuária.
- Atualizar sempre este prompt e o livro técnico.
- Não revelar nem gravar segredos; a pessoa usuária coloca as chaves no Render.
- No Supabase de produção, a proteção do Claude Code bloqueia o "Run" do SQL Editor: deixar o SQL pronto no editor e a pessoa usuária clica.
- O token do `gh` não tem o escopo `workflow`: arquivos em `.github/workflows` são criados pelo site do GitHub.

## Estado — 14/11/2026

- Código e testes prontos (120 testes); CI do GitHub em `.github/workflows/test.yml` (Node 22 e 24).
- No ar: bot `@mvpcomerciobot`, serviço `pedidos-chatbot` no Render (projeto "MVP Comércio", https://pedidos-chatbot.onrender.com) e Supabase `comercio-chatbot` (antigo `barbearia-chatbot-dev` renomeado; as tabelas da barbearia continuam lá, sem uso).
- `/start` verificado em 14/11 às 08:23. No primeiro pedido real (08:35), o modelo dobrou o carrinho e escreveu o próprio resumo, sem botões; corrigido com resumo oficial, revisão automática e trava de inclusão repetida (livro 6.4). Depois do deploy (08:44), o teste de ponta a ponta passou: resumo oficial com botões, pedido #1 gravado, aviso à equipe, toque duplo sem duplicar, `/status 1 preparo` com aviso ao cliente e `/meuspedidos` (livro 6.5). O pedido #1 de teste está "em preparo" no banco.
- Os botões da revisão somem depois de usados (livro 6.6). No teste deles (livro 6.7): troco 0 passou a valer como "sem troco"; texto do modelo pedindo confirmação sem revisão é trocado pelo resumo oficial ou pela lista do que falta; o token do bot vazou no log do Render num erro de rede e agora é mascarado (o token precisa ser trocado no BotFather). Melhoria possível: separar o chat da equipe do chat de cliente nos testes.
- Taxa de entrega por bairro de Santos (livro 6.8): 53 bairros na tabela `delivery_zones` do Supabase, R$ 5 no Campo Grande até R$ 13, morros com R$ 2 a mais. A pessoa usuária edita as taxas no painel do Supabase; o bot relê a cada 5 minutos.
- O exemplo está aberto 24 horas (`00:00` às `00:00`) só para testes: ajustar o horário real antes de produção.
- Instagram: porta `POST /channels/instagram/messages` para a vitrine (`robsonlouro/vitrine-instagram`), com núcleo de conversa sem canal (livro 6.9). Variáveis novas: `VITRINE_AGENT_SECRET` (igual na vitrine) e `VITRINE_URL`. No Telegram não há vitrine: cada agente tem o próprio bot.
- Conversa parada há mais de 3 horas recomeça sem carrinho, revisão e histórico (livro 6.10); antes, um carrinho de teste antigo entrou no pedido #2.
- Instagram funcionando de ponta a ponta: pedido #3 feito pelo Direct em 15/11 (livro 6.11). Comandos de barra são traduzidos para comandos digitados no Instagram. Avisos de status acordam a vitrine pelo Supabase; `VITRINE_URL` configurada no Render (livro 6.12). Aviso de status confirmado no Direct em 15/11 às 15:16; comandos colados em formato de código agora são reconhecidos (livro 6.13).
- Próximo (antigo): a mesma porta no agente de agendamento; teste ponta a ponta pelo Direct.
