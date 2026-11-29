# Contribuindo com o Reflex

Que bom que você quer ajudar! Issues e pull requests são bem-vindos.

## Antes de começar

- Para mudanças grandes, abra uma issue antes, para combinarmos o caminho.
- Leia a [arquitetura](docs/arquitetura.md): ela explica como o agente funciona e como adicionar ferramentas ou provedores de IA.

## Ambiente

```bash
git clone https://github.com/lucaseduardo1656/reflex.git
cd reflex
npm install
npm run check   # testes offline: não precisam de chave nem gastam API
```

Para testar de verdade no WhatsApp, use um número secundário (veja o [README](README.md)).

## Pull requests

- `npm run check` precisa passar. Funcionalidade nova vem com teste em `scripts/selftest.js`.
- Mantenha o projeto leve: sem dependência nativa (ele precisa rodar no Termux) e sem banco ou serviço externo obrigatório.
- Opções novas viram variáveis no `.env`, documentadas no [`.env.example`](.env.example) e em [docs/configuracao.md](docs/configuracao.md).
- Textos para o usuário e comentários de código em português do Brasil.
- **Nunca** inclua chaves de API, números de telefone reais, o arquivo `.env` ou a pasta `data/`.

## Reportando bugs

Abra uma issue com o que você fez, o que esperava e o que aconteceu, junto com o trecho relevante do log. **Antes de colar o log, apague números de telefone, nomes e conteúdo de conversas.**

Vulnerabilidades de segurança **não** devem ir para issues públicas: veja [SECURITY.md](SECURITY.md).
