# Parte3D

Ferramenta web para **dividir modelos 3D para impressão**: corta peças grandes para caber na mesa da impressora, adiciona pinos de encaixe e separa modelos pintados em uma peça por cor.

Roda **100% no navegador**: nenhum arquivo sai do computador. Não precisa instalar nada nem criar conta.

## O que ela faz (v0.1)

| Função | Descrição |
|---|---|
| Abrir arquivos | STL, OBJ e 3MF (Bambu Studio, OrcaSlicer, Creality Print, Orca-Flashforge, PrusaSlicer e 3MF padrão) |
| Perfis de impressora | Bambu Lab, Creality, Flashforge, Prusa e outras, mais tamanho personalizado |
| Ajustar à impressora | Corta automaticamente em blocos que cabem na mesa (testa girar 90°); dá para ver e mexer em cada pino antes |
| Corte manual | Plano em X, Y ou Z, com posição e inclinação, e pré-visualização |
| Conectores | Pinos soltos (furo nos dois lados) ou pino fixo em um lado, com folga ajustável |
| Dividir por cor | Lê a pintura multicor do slicer e gera uma peça sólida e fechada por cor |
| Unir / separar | Une peças selecionadas ou separa partes soltas |
| Vista explodida | Afasta as peças para conferir os cortes |
| Exportar | 3MF com as peças distribuídas na mesa e as cores, ou STLs em .zip |
| Desfazer/refazer | Ctrl+Z / Ctrl+Y |

## Como usar

- **Online:** <https://parte3d.geniusnexx.duckdns.org> (VPS da empresa) ou <https://leddzeppellin.github.io/parte3d/> (GitHub Pages).
- **No computador** (é preciso um servidor local, porque o navegador bloqueia módulos abertos direto do disco):
  - Windows: `powershell -ExecutionPolicy Bypass -File tools\serve.ps1` e abra <http://localhost:8080>
  - Mac/Linux: `python3 -m http.server 8080` na pasta do projeto e abra <http://localhost:8080>

Testes automáticos: com o servidor rodando, abra <http://localhost:8080/tests/>.

## Documentação

| Arquivo | Para quê |
|---|---|
| [HANDOFF.md](HANDOFF.md) | **Comece por aqui.** Estado atual, próximos passos e histórico das sessões |
| [docs/FLUXO-GIT.md](docs/FLUXO-GIT.md) | Como trabalhar entre o PC do serviço, o PC de casa e o Mac |
| [docs/ARQUITETURA.md](docs/ARQUITETURA.md) | Como o código está organizado e por quê |
| [docs/ROADMAP.md](docs/ROADMAP.md) | O que vem a seguir |
| [docs/FORMATO-3MF.md](docs/FORMATO-3MF.md) | Como os slicers gravam pintura e filamentos no 3MF |
| [CHANGELOG.md](CHANGELOG.md) | Mudanças por versão |
| [CLAUDE.md](CLAUDE.md) | Regras para o Claude Code neste projeto |

## Tecnologia

HTML + JavaScript (módulos ES), **sem etapa de build**. Bibliotecas carregadas do CDN jsDelivr com versão fixa:
[three.js](https://threejs.org) (visualização), [manifold-3d](https://github.com/elalish/manifold) (cortes e operações booleanas em WebAssembly) e [fflate](https://github.com/101arrowz/fflate) (zip do 3MF).
