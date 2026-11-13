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

## Estado — 13/11/2026

- Código e testes prontos (68 testes).
- Pendente: criar o bot no BotFather, o projeto no Supabase (pausar `barbearia-chatbot-dev` para caber no plano gratuito), aplicar `supabase/schema.sql`, criar o serviço no Render e testar ponta a ponta no Telegram.
- Depois: CI pelo site do GitHub; seletor de agentes; Instagram.
