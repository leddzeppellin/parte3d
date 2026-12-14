# HANDOFF: Parte3D

> **Leia isto primeiro em qualquer máquina.** Este arquivo é atualizado em todo commit e diz onde o
> trabalho parou. Para retomar com o Claude Code: abra a pasta do projeto e diga
> *"leia o HANDOFF.md e vamos continuar"*.

## Links
- App publicado (GitHub Pages, atualiza 1 a 2 min após cada push na `main`): <https://leddzeppellin.github.io/parte3d/>
- Testes online: <https://leddzeppellin.github.io/parte3d/tests/>
- Repositório: <https://github.com/leddzeppellin/parte3d>

## Estado atual (v0.1.0)

**Funciona e está testado** (16 testes automáticos em `tests/`, todos passando):
- Abrir STL, OBJ e 3MF; 3MF do Bambu Studio/OrcaSlicer/Creality Print/Orca-Flashforge (pintura `paint_color`,
  filamento por objeto e parte, cores dos filamentos), PrusaSlicer (`slic3rpe:mmu_segmentation`, volumes) e
  3MF padrão (basematerials/colorgroup, unidades, componentes em outros arquivos, transformações).
- Partes modificadoras/negativas dos slicers são ignoradas.
- Validação de malha fechada ao abrir, com botão ⚕ "Reparar" por peça.
- Perfis de impressora (Bambu, Creality, Flashforge, Prusa e outras, mais personalizada), salvos no navegador.
- Ajustar à impressora (grade de cortes, testa girar 90°), corte manual com inclinação e pré-visualização.
- Conectores: pino solto (furo dos dois lados) ou pino fixo; até 2 pinos por "ilha" da seção, recuados da parede.
- Dividir por cor (cada cor vira uma casca sólida com a profundidade escolhida; a cor de maior área vira o corpo).
- Unir, separar partes soltas, vista explodida, desfazer/refazer, filamentos editáveis.
- Exportar 3MF (peças distribuídas em mesas, cores via basematerials) e STLs em .zip.

**Verificado no navegador** (Chromium, Windows): exemplo embutido → ajustar para A1 mini com pinos, corte inclinado com
pino fixo, dividir por cor. **Ainda não testado com arquivos reais** de cada slicer (Bambu/Orca/Creality/Flashforge/Prusa).

**Limitações conhecidas:**
- Ao exportar uma peça ainda pintada (sem dividir por cor), a pintura não vai junto: só a cor do filamento principal.
- Em cortes sucessivos, um pino de um corte anterior pode ser atravessado por um corte novo, se estiverem perto.
- Dividir por cor em modelos com muitos triângulos pintados (100 mil ou mais) pode demorar vários segundos.
- Os perfis de impressora usam o volume anunciado pelo fabricante; confira na sua máquina.

## Próximos passos (em ordem)
1. Testar com arquivos reais da empresa (Bambu, Creality, Flashforge) e corrigir o que aparecer.
2. Numerar as faces de corte (texto em baixo relevo) para facilitar a montagem.
3. Ferramenta de pintura (pincel) dentro do app, para STL que não tem cor.
4. Exportar 3MF no formato do Bambu/Orca, com uma mesa por cor e a pintura preservada.
5. Encaixe (folga) entre as peças de cor, para montagem por encaixe.
Lista completa em [docs/ROADMAP.md](docs/ROADMAP.md).

## Como está organizado (resumo)
- `index.html` + `css/app.css`: interface.
- `src/main.js`: liga a interface ao estado, ao visualizador e ao worker.
- `src/state.js`: peças, filamentos, seleção, desfazer/refazer.
- `src/viewer.js`: cena 3D (three.js).
- `src/io/`: leitura (STL/OBJ/3MF, pintura) e exportação.
- `src/geo/worker.js`: operações de geometria com manifold-3d (WASM), fora da tela.
- Detalhes em [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

## Decisões tomadas
- **Sem build e sem servidor:** abre em qualquer máquina com navegador e pode ser publicado no GitHub Pages.
- **manifold-3d** para cortes e booleanas: gera peças sempre fechadas e imprimíveis.
- **Dividir por cor por "cascas":** cada triângulo pintado vira um prisma para dentro, com a profundidade escolhida;
  a união dos prismas é intersectada com o modelo. A cor com maior área fica como corpo. Isso garante que a soma
  das peças é exatamente o modelo original (testado).
- **Repositório público** no GitHub (escolha do usuário), para usar o GitHub Pages grátis.

## Histórico de sessões
<!-- Mais recente primeiro. Uma linha por commit: data · máquina · o que mudou -->
- 2026-12-14 · PC do serviço (Windows) · Repositório público criado no GitHub, GitHub Pages ligado, links registrados aqui e no README.
- 2026-12-14 · PC do serviço (Windows) · Projeto criado: v0.1.0 com abrir/cortar/ajustar/conectores/dividir por cor/exportar, testes, documentação e fluxo Git entre máquinas.
