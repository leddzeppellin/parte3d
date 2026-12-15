# Instruções para o Claude Code: Parte3D

Este projeto é desenvolvido em várias máquinas (PC do serviço, PC de casa, Mac). O Git/GitHub é a ponte
entre elas e o **HANDOFF.md** é a memória de trabalho compartilhada. Siga estas regras sempre.

## Ao começar uma sessão
1. `git pull` (ou avise se houver mudanças locais não commitadas).
2. Leia **HANDOFF.md** inteiro antes de qualquer mudança. Ele diz o estado atual, o que está em andamento e os próximos passos.
3. Se a máquina for nova, confira `docs/FLUXO-GIT.md` (rodar `tools/setup.ps1` ou `tools/setup.sh` uma vez).

## A cada commit (obrigatório)
- Atualize **HANDOFF.md** no MESMO commit:
  - seção "Estado atual" (o que funciona, o que não funciona);
  - seção "Próximos passos" (ordem de prioridade);
  - adicione uma linha no topo de "Histórico de sessões" com data, máquina (se souber) e o que mudou.
- Se a mudança for visível para o usuário, adicione uma linha em **CHANGELOG.md** (seção "Não lançado").
- O hook `.githooks/pre-commit` bloqueia commits que não incluem HANDOFF.md
  (exceção consciente: `SKIP_HANDOFF=1 git commit ...`).
- Mensagens de commit em português, no imperativo: "Adiciona corte por esboço", "Corrige leitura de 3MF do Prusa".
- Faça `git push` ao final do trabalho, para a outra máquina receber.

## Convenções do código
- Interface e comentários em **português do Brasil**.
- Sem etapa de build: HTML + módulos ES. Dependências por CDN com **versão fixa** (ver `index.html` e `src/geo/worker.js`).
  Ao trocar versão de biblioteca, troque nos dois lugares, no `tests/index.html` e na lista `CDN` do `sw.js`.
  Arquivo novo em `src/`: acrescente na lista `APP` do `sw.js` (senão só entra no cache offline depois de usado).
- Geometria pesada só no worker (`src/geo/worker.js`). A página nunca usa manifold diretamente.
- Peças são imutáveis: cada operação cria peças novas (`makePart`) e chama `commit()` (histórico de desfazer).
- Todo objeto manifold criado no worker passa por `track()` para liberar memória do WASM.

## Testar
- Servidor: `powershell -ExecutionPolicy Bypass -File tools\serve.ps1` (Windows) ou `python3 -m http.server 8080` (Mac).
- Testes: abrir `http://localhost:8080/tests/`; o resultado fica em `window.__results` (`failed`, `total`).
  Sem abrir o navegador: `node tools/run-tests.mjs` (Chrome sem janela). O GitHub Actions roda o mesmo a cada push.
- Antes de commitar mudanças em `src/io` ou `src/geo`, rode os testes e acrescente um teste para o caso novo.

## Publicar na VPS
- A VPS baixa sozinha cada push na `main` (cerca de 1 min depois). Detalhes em `docs/DEPLOY.md`.
- A VPS tem muitos outros sites atrás do mesmo Caddy: nunca reinicie o Caddy; faça backup, valide e use `caddy reload`.
- Nunca grave o IP da VPS nem a chave no repositório (é público).
