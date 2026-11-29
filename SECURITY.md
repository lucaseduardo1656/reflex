# Segurança

## Reportando uma vulnerabilidade

**Não abra uma issue pública** para falhas de segurança.

Use o recurso de reporte privado do GitHub: aba **Security → Report a vulnerability** deste repositório. Descreva o problema, como reproduzir e o impacto. A resposta vem assim que possível.

## Boas práticas para quem usa o Reflex

- **Chaves de API ficam só no `.env`.** Nunca faça commit desse arquivo nem o mande em chats.
- **A pasta `data/` é sensível:** contém o histórico das conversas, as memórias e a sessão do WhatsApp (quem tiver `data/baileys-auth/` consegue se passar pelo seu número). Não compartilhe e não faça commit dela.
- **Restrinja quem pode usar** com `ALLOWED_NUMBERS`. Sem isso, qualquer pessoa que mandar mensagem ao bot gasta a sua cota de API e pode tentar manipular o agente com instruções escondidas em mensagens, links ou arquivos.
- **Cloud API:** configure `CLOUD_APP_SECRET`, para que o webhook rejeite mensagens que não vieram da Meta.
- **Baileys não é oficial:** use um número secundário.
