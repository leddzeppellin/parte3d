# HANDOFF: Parte3D

> **Leia isto primeiro em qualquer máquina.** Este arquivo é atualizado em todo commit e diz onde o
> trabalho parou. Para retomar com o Claude Code: abra a pasta do projeto e diga
> *"leia o HANDOFF.md e vamos continuar"*.

## Links
- **App na VPS da empresa:** <https://parte3d.geniusnexx.duckdns.org> (atualiza sozinho cerca de 1 min após cada push na `main`; ver [docs/DEPLOY.md](docs/DEPLOY.md)).
- App publicado (GitHub Pages, atualiza 1 a 2 min após cada push na `main`): <https://leddzeppellin.github.io/parte3d/>
- Testes online: <https://leddzeppellin.github.io/parte3d/tests/>
- Repositório: <https://github.com/leddzeppellin/parte3d>

## Estado atual (v0.23.3)

**Funciona e está testado** (130 testes automáticos em `tests/`, todos passando):
- **Suíte em paralelo:** `/tests/?parte=k/n` roda uma fatia dos testes; abrir 4 `node tools/run-tests.mjs "<url>/tests/?parte=1/4"`
  (até 4/4) ao mesmo tempo cobre tudo em bem menos tempo.
- **Película em parede reta corrigida (v0.23.3).** `smoothTrace` encolhe o contorno (cerca de passo²/raio) e a reta entre pontos
  espaçados passa por dentro da parede; além de `grow` sobrava uma película no resto. `hugSurface` (contour.js) devolve à
  superfície (`nearSurface`, no worker) o que afundou mais de 0,6 × `grow`, e só cria pontos onde precisa. O que está fora
  da peça (ex.: dentro de um sulco) não muda. Película em 19 de 28 traços de poste antes; agora em 2 (menos de 10 pontos
  irregulares na volta). Loki: 4 de 5 traços bons idênticos; o chifre muda 0,08%. `foot.json` é um traço com saltos: não serve de referência.
- **Prévia da cauda de andorinha rápida (v0.23.2).** O teste de deslizar roda no sistema da tampa (`cutL`, `restL`): 0,8 → menos de 0,1 s.
  `traceCache` guarda o que depende só do traço (peça, lado, tampas, divisões; `once(nome, conta)` em `planContour`), até
  600 mil triângulos; `dropContourCache(true)` preserva, sem argumento apaga os dois. Os objetos dele aparecem também no plano
  de `contourCache`, mas só `dropTraceCache` os libera. Na dúvida do lado, `startSplit` mede os dois e só termina o menor.
  - Loki (chifre), já aquecido: primeira prévia 3,6 → 2,6 s; outra largura 3,5 → 0,7 s; outra tampa 2,7 → 1,1 s. Conferidos 9
    casos (6 traços, tampa curva e plana): volumes, triângulos, direção e avisos iguais à v0.23.1.
- **Dividir cor mais rápido (v0.23.1).** `planPieces` tira cada peça do que sobrou das anteriores (`rest`), e o resto final é o
  corpo; antes refazia a união das já retiradas a cada peça (metade do tempo com 8 partes). `separationField` percorre só os
  nós em uso (`L`) e descarta pela caixa do triângulo; `isoMesh` guarda só duas fatias. As contas da grade são as mesmas:
  saída idêntica bit a bit à v0.23.0; com o `rest`, mudam só alguns triângulos (menos de 0,2%) e os volumes ficam iguais (0,01 mm³).
  - Medido sozinho neste PC, com folga e pinos: Loki 3 partes 5,8 → 4,4 s; 5 partes 13,7 → 10,9 s; 8 partes 43 → 18 s;
    Exemplo 8,5 → 6,2 s. O que sobra está espalhado (grade, malha, booleanas); o próximo ganho seria achar o tamanho
    da grade sem até 6 rodadas grossas por bloco.
- **Encaixe pino a pino no Ajustar à impressora (v0.23.0).**
  - Worker: `planBlocks` corta tudo sem pinos e acha as divisas (pares de blocos vizinhos na grade, `cell`), cada uma com a
    seção, a área e as fichas automáticas; `pinBlocks` põe as fichas e grava os números. Op `fitplan` = prévia (guardada em
    `contourCache.color`, com `plan.grid`); `fit` com `plan` + `pins` corta. `jointCtx` monta o par de blocos (`pairSolid`)
    como a peça a conferir: a parede do corte vizinho conta como parede.
  - **Defeito que existia até a v0.22.0:** com corte em mais de um eixo, os pinos iam na face inteira e o corte seguinte passava
    por eles (cubo de 100 em 2×2×2: pino em y 46,2 com o plano em y 50). Agora não acontece; há mais pinos e mais números.
  - Tela: o mesmo `colorEdit`, com `kind: 'fit'`; o quadro `#color-joints` muda de painel. Mexer nos conectores, na mesa ou em
    "Testar girar" refaz a prévia. Só as divisas mexidas são conferidas de novo ao cortar.
  - **Conferido:** corte num eixo só idêntico à v0.22.0 no Exemplo (solto e preso: lugares, volumes e triângulos). Loki em mesa de
    100 mm: 18 divisas, prévia 7 s, troca de divisa até 0,4 s, corte 1,1 s; 8 divisas sem pino automático (casca fina).
- **Encaixe pino a pino no Dividir cor (v0.22.0).** Só no método "Peças para montar" (cor, região clicada e Propor partes).
  - Worker: `splitPieces` virou `planPieces` (peças sem pinos + `joints`: divisas entre blocos, com direção de montagem, fichas
    automáticas de `piecePins` e, na prévia, a face) e `pinPieces` (põe as fichas). Automático e editado usam o mesmo caminho.
    Op `colorplan` = prévia, guardada em `contourCache.color` (id `plan`); `colorsplit` com `plan` + `pins` (uma lista por
    divisa) só põe os pinos; sem a prévia guardada, refaz as contas. `jointCtx` (montado ao abrir a divisa) = modelo menos
    as outras peças; `jointCheck` confere uma divisa, `pinCheck` com `joint` confere um pino.
  - Todos os pinos de uma divisa são paralelos à direção de montagem (senão não monta), não perpendiculares à face.
    `jointBack`: numa divisa curva, a base do pino preso entra mais fundo na peça.
  - Tela: `colorEdit` em main.js; o editor abre uma divisa por vez e `joints.close()` / `resume` guardam as outras com o Desfazer
    de cada uma. Mudar opção refaz a prévia; trocar de peça fecha.
  - **Conferido:** automático idêntico à v0.21.2 no Exemplo (solto e preso: volumes e triângulos). Loki (Propor partes, 3 partes):
    prévia 7 s, trocar de divisa 1,5 s, corte 1 s. Um dos chifres fica sem pino automático (parede do elmo fina); à mão cabe um de
    5 mm entrando 1,4 e 1,9 mm.
  - **Fora:** embutidos e casca fina (sem prévia). Na vista separada só aparecem as duas peças da divisa.
- **Prévia do contorno rápida (v0.21.2).** `capSurface` faz o cortador no sistema da tampa (`cutterL`, n = Z) e `splitByCutter`
  gira a peça para lá, divide e gira de volta. Antes, inclinado, cada triângulo da parede da coluna (fino e com centenas de mm)
  tinha uma caixa do tamanho da peça e a booleana testava quase tudo contra tudo. **Regra: booleana com coluna alta de muitas
  faces se faz com as paredes paralelas a um eixo.** A tampa curva também não é mais calculada duas vezes. Loki, sozinho neste
  PC: pinos 24,6 → 2,7 s; tampa plana com pinos 7 s; cauda de andorinha 9 a 16 s (o que sobra é o teste de deslizar, `moved`).
  Conferido contra a v0.21.1: volumes iguais (até 0,004 mm³) e vértices do resto a menos de 0,05 mm; o pino automático caiu
  2,3 mm ao lado (empate).
- **"Caminho fora da placa" no Flash Studio (v0.21.1).** Causa: a **saia** (1 volta no padrão genérico do slicer, que
  completa o que o nosso 3MF não diz) ia de X −0,3 a 220,3 na peça de 200 mm. A margem não mudava nada: até 10 mm a peça fica
  no mesmo lugar. Correção: `skirt_loops: '0'` em `projectSettings` (export.js), como nos perfis oficiais da AD5X e da Bambu.
  A borda (brim) o slicer recorta sozinho no limite da mesa (conferido até 217 mm). Conferido no OrcaSlicer CLI
  (`--slice N`): as 3 mesas do Exemplo na AD5X ficam dentro (brim 2,1 a 217,9). No Flash Studio, o usuário fatiou as 3 mesas sem erro (2026-12-28).
- **Relatório da importação e cena guardada (v0.21.0, item 5, o último da ordem combinada).**
  - Malha: `meshHealth`, `orientFaces`, `splitShells` em `src/geo/mesh.js`. Op `validate` com `report: true` devolve `before`
    (números do arquivo) e `insideOut`, ou `{ failed: 'flat' | 'open' }` sem lançar erro: a peça entra como veio e a linha
    fica vermelha. Op `repair` devolve `{ ok: false, before, after }` quando não fecha; chapa sem volume sai da peça só
    se for até ~10% da superfície. Textos em `src/importreport.js` (`judge`, `healthLines`, `closeText`); tela em
    `renderImportReport`/`reportRow` (main.js), usada também pelo Verificar malha.
  - Cena: `src/io/scenestore.js` (IndexedDB `parte3d`, gavetas `current` e `backup`, uma malha por peça, tudo numa
    transação) e `src/scenekeeper.js` (guarda 1 s depois da mudança; seleção não conta; ao fechar guardando, o navegador
    pergunta). Só uma aba guarda (`navigator.locks`); as outras avisam e assumem quando ela fecha. Marca
    `parte3d.restoring`: se a página caiu enquanto abria a cena, pergunta antes de tentar de novo.
  - **Testes:** com `?teste=` na URL nada é guardado; `&guardar=<nome>` usa um banco só do teste. Nunca abrir o app num
    teste sem `?teste=`: `/tests/` tem a mesma origem e mexeria na cena de verdade.
  - **Loki (148 mil faces):** guarda em segundo plano (pausa máxima de 15 ms na tela), 3 MB, reabre em menos de 1 s.
  - **Não guarda:** o histórico do Ctrl+Z nem ferramenta aberta. Duas abas conferidas no Chrome (a segunda avisa e assume quando a primeira fecha); falta de espaço no navegador não foi testada.
- **CI travou uma vez (2026-12-28, commit 28363e6):** a página de testes não terminou em 10 min; o mesmo commit passou na
  repetição (226 s) e aqui (244 s, suíte inteira). Causa desconhecida. Agora cada teste tem limite de 150 s e o
  `tools/run-tests.mjs` diz em qual parou. Se voltar, o nome do teste estará no log.
- **Encaixe individual por pino (v0.20.0, item 4 da ordem combinada).** Vale no Contorno (a prévia já abre com o editor)
  e no corte por plano (botão "Ver e editar os encaixes", no lugar do antigo "Pôr com o mouse").
  - `src/geo/pins.js` (sem dependências, página e worker): a ficha do pino `{ p, kind, shape, style, size, len2, up, down,
    tol, angle, male }` (`up` = peça do lado da normal: recorte ou peça A), limites (`normPin`), textos dos avisos.
  - Worker: `editorData` (prévia do contorno em `preview.edit`; no plano, op `cutPlan`) devolve pinos conferidos, face do
    corte e as duas peças separadas. Op `pinCheck` → `checkPin`: passa da face? fura? parede < 1 mm? encosta noutro?;
    com `full`, quanto cabe de cada lado (`room`). Usa o contexto guardado em `contourCache.ctx` (um só por vez: abrir
    outra prévia troca). O corte recebe `pins` (contorno) ou `conn.pins` (plano) → `applyPinSpecs`. Sem mexer em nada,
    o contorno corta pelo caminho automático de sempre.
  - Página: `src/jointeditor.js` (painel `#joint-editor`, que muda de `.joint-slot`; uma conferência por vez, sempre com o
    último estado; desfazer próprio) e `setJoints` / `setJointPins` / `setJointApart` / `onJoint` no viewer.
    `window.__parte3d.joints` para testar. Ctrl+Z e Delete, com a prévia aberta, só mexem nos pinos.
  - Formato D novo; quadrado vira retângulo com "Comprimento". **Decisões:** "afundamento" virou quanto entra em cada
    peça; cauda de andorinha continua para o corte inteiro (precisa deslizar por um lado aberto; no meio da face não
    monta); pino com problema grave pergunta antes de cortar, não proíbe. Mudar uma opção geral ou o plano refaz os pinos.
  - **Fora desta versão:** Ajustar à impressora continua com os pinos automáticos (Dividir cor: ver a v0.22.0).
  - **Loki (chifre com o sulco):** 50 a 75 ms por movimento ao arrastar, 0,7 s ao soltar; corte 1,7 s. Prévia: ver a v0.21.2.
  - Corrigido junto: `sectionIslands` contava migalhas de área ~0 (recuo de borda cheia de vértices) como ilhas, e cada
    uma ganhava um pino: o chifre do Loki tinha 8 no automático, agora 1.
- **Mesa (v0.19.0, item 3 da ordem combinada).** `src/geo/layflat.js` (sem manifold): `measureFace` mede uma face
  candidata (normal que vai para baixo): contato = área dos triângulos a até 10° da horizontal e 0,2 mm da mesa;
  suporte = área projetada virada para baixo, mais inclinada que 45°, no ar; altura; base = área da face no fecho
  convexo. Nota `contato + 0,2·base − 0,6·suporte` (empate de 1%: a mais baixa); `weakSupport` = contato < 0,5 cm² ou
  < 30% da base. A op `layflat` do worker mede as 24 maiores faces do fecho e devolve `normal` (a melhor) e `options`
  (6). Isso muda o deitar depois de dividir também. Painel Tamanho: "Deitar na melhor face" com 1 peça mostra
  `#lay-report` com as opções (clique troca, sempre a partir da peça de antes: `layPick`); "Deitar na face clicada" mede
  com `measureFace` na página. Tamanho real (`#size-by` altura/maior lado + `#size-target`) com antes/depois em
  `#size-preview`; `scaleSelection` serve aos dois botões. `fitOf(size)` (main.js) = 'ok' / 'turn' (só de lado ou na
  diagonal, de 1 em 1° em Z) / 'no'; `fitWarning` entra no status de escalar, deitar e organizar. `arrangeOnBed` e
  `arrangeByFilament` ganharam `margin` (borda) separado de `gap` (entre peças); o app passa a margem da impressora.
  - **Flash Studio (instalado aqui):** o 3MF abre com as mesas certas; ao abrir, pedia `G92 E0` na troca de camada, resolvido
    com `before_layer_change_gcode` no `project_settings.config`. O erro "fora da placa" foi resolvido na v0.21.1 (acima).
    O `flash studio.exe --slice` por linha de comando cai (segfault): usar o OrcaSlicer CLI ou a tela.
- **Seguir o sulco no contorno (v0.18.0, item 2 da ordem combinada).** Caixa "Seguir o sulco, até N mm" (padrão ligado,
  4 mm; guardada com as opções do contorno). Ao fechar o traço, `snapContour` (main.js) chama a op `snapTrace` do worker
  → `snapToGroove` em `src/geo/segment.js`: corredor = arestas da malha que passam a até N mm do traço (e viradas para o
  mesmo lado que ele: não pula para a outra face de parede fina); caminho mais barato pelas arestas dando **uma volta
  só** (grafo de duas camadas: atravessar a "costura" no começo do traço passa da 1ª para a 2ª; 1ª passada acha onde
  fechar, 2ª faz a volta exata). Custo da aresta `L·(0,03 + liso·(1 + 1,5·(d/N)²))`, com liso = `exp(-κ/σ-(θ/25°)²)`
  (as mesmas contas do Propor partes, agora em `valleyEdges`, guardadas por peça em `edgeCache`). Menos de 25% no
  sulco ou corredor partido → fica o traço do usuário, com aviso. Com o sulco procurado, sempre para na prévia (traço
  verde + o original apagado, `viewer.setTrace({ snapped, raw })`); mudar opção com a prévia aberta nunca corta sozinho
  (`finishContour({ noCut })`). `window.__parte3d.contour` dá o contorno em andamento (testar sem desenhar).
  - **Loki:** traço 2,7 mm (até 5,5) acima do sulco do pé do colar → 0,03 mm do sulco, 100% no vinco, 0,2–0,5 s;
    corte de 73,5 cm³ (= chifre + colar do Propor partes); o traço sem puxar dava 68,8. Com 1 mm não alcança (fica o
    traço); com 2 mm, 71%. Traço numa região lisa: "não há vinco", fica o traço.
- **Propor partes (v0.17.0, sprint "propor partes + malha + encaixe editável + mesa inteligente" de 2026-12-21, item 1).**
  O usuário deixou debater o pedido: a ordem combinada é 1) Propor partes, 2) Seguir sulco no contorno (reaproveita o
  campo de sulcos), 3) Mesa (critério do deitar, avisos, escala por maior lado, testar 3MF no Flash Studio), 4) Encaixe
  individual (depois do teste da v0.16), 5) relatório da importação + guardar a cena no navegador. Os itens 2, 4 e 5 do
  pedido já existiam quase inteiros (Verificar malha no Reparar, preset AD5X/margem/espaço/Organizar/mesas/3MF por mesa,
  Tamanho em mm com proporção); diagnóstico "por peça gerada" não faz sentido (o manifold só devolve sólido fechado).
  - `src/geo/segment.js` (sem dependências): curvatura de vale por aresta (ângulo/distância dos centros, só dobra para
    dentro) + ângulo da dobra (25°) → peso `L·exp(-κ/σ-(θ/25°)²)` (σ = p90 das curvaturas de dobras > 1°). Divisor de
    águas no campo de sulco que **não atravessa aresta de sulco**; bacias pequenas (< 1/4000 da área) fundidas na
    vizinha de borda mais lisa até ≤ 1600 bacias. Bisseção espectral no grafo de bacias (Laplaciano com a área, Lanczos
    com reortogonalização, 4 autovetores, porque num modelo simétrico o 2º só separa as metades), varredura pelo menor
    peso de corte / √área do lado menor; cada lado fica com um pedaço só. `propose`: divide sempre a parte com o corte
    mais barato; automático para no primeiro corte com custo > 0,35 (fração do corte fora de sulco) ou que gere parte
    < 3% da pele (até 8). Travadas não mudam; o resto é recalculado do zero (− e + refazem do começo, determinístico).
  - Worker: op `segment` (`segCache` guarda a análise da última peça; `split` = subdividir). `colorsplit` aceita
    `blocks: true` (tudo bloco inteiro, nomes "parte N").
  - Tela (`proposal` em main.js, bloco "Modelo de uma cor só" no painel Dividir cor): `viewer.setFaceColors` pinta cada
    triângulo sem mudar a peça; escolher na lista ou clicando (com escolha, as outras ficam cinza); Juntar e Subdividir
    deixam o resultado travado (🔒); trocar de ferramenta, desfazer ou a peça mudar descarta a proposta. "Cortar nas
    partes" faz uma pintura provisória (filamento = parte) e chama o `colorsplit` com os pinos e as mesas do painel;
    depois todas voltam ao filamento da peça. Peça já pintada com 2+ cores é recusada (usar o Dividir).
  - **Loki (148.400 triângulos):** análise 0,4 s, proposta 1,4 s, 3 partes: os dois chifres com o colar (18,4% cada,
    corte no pé do colar, 94–95% no sulco) e o corpo. Corte em 7,7 s: 3 peças fechadas, 1 pedaço cada, 77,5 + 74,4 +
    71,7 cm³ (+ furos ≈ 224,3), 1 pino; a outra junta ficou sem pino (parede fina do colar), dito na mensagem.
    Com + : 4ª parte = colar separado do chifre, depois uma "asa" central (6,6%).
  - **Não testado:** modelos sem sulco claro (orgânicos lisos) dão poucas partes ou cortes ruins (o custo aparece em
    "Cortes no sulco"); o − não junta partes que não se tocam.
- **Sprint "robustez e primeira impressão" (pedido do usuário em 2026-12-16; 3 prioridades, uma por commit; não mexer na lógica
  do dividir por cor):**
  - **P1 feita: importação nunca falha em silêncio.** `openFiles` (main.js) só faz `commit` depois de ler e validar tudo;
    qualquer erro (inclusive o worker caindo no meio da validação) cancela a importação e a cena anterior fica intacta.
    Antes, se o worker morria por memória, cada `validate` falhava na hora, as peças entravam sem conferir e o
    "Substituir?" apagava a cena (provável causa do "o upload apagou o modelo aberto"). `explainImportError` (load.js)
    classifica: formato, memória (RangeError, `Aborted()`, worker caído), corrompido (zip/XML/sem malha) ou outro, com o
    que tentar. A mensagem vai num aviso na vista 3D (`#notice`, aparece mesmo quando a barra de status sai da tela) e na
    barra. Arquivo > 15 MB (`BIG_FILE`) mostra aviso de memória sem bloquear; pintura com > 500 mil triângulos também.
    `client.js`: erro fatal (`Aborted`, memória) ou queda do worker rejeita o que estava pendente com `err.fatal` e
    recria o worker (intervalo mínimo de 3 s se ele nem carrega). Cópias: `load3MF` devolve `copies` (objetos com mais
    de um `<item>`); se faltar alguma, avisa "A placa tinha N cópias de X; importei M. Use Duplicar para mais." (o leitor
    já importa todas as cópias; o aviso cobre o caso de alguma falhar). Op de teste `crashTest` no worker simula o
    `Aborted()`. **Não dá para evitar:** a aba do navegador cair por falta de memória (aí a página recarrega vazia).
  - **P2 feita: porta de entrada.** Cena vazia mostra o cartão `#welcome` na vista 3D (promessa "Modelo colorido de AMS?
    Separe em peças por cor e imprima sem AMS, direto no navegador.", botão "Ver com o exemplo" em destaque, "Abrir meu
    arquivo", os 4 passos e o selo); some quando há peça (`renderWelcome`, chamado em `renderParts`). Selo
    "Seu arquivo não sai do seu computador." (`.privacy`) também no painel Arquivo. Caminho principal `#flow` no alto da
    barra (1 Abrir → 2 Impressora → 3 Dividir cor → 4 Exportar): cada passo abre o painel certo; o 1 ganha ✓ com peça e o
    passo aberto fica aceso (`renderFlow`). Painel Impressora (`#printer-panel`) subiu para logo depois do Arquivo. Grade
    de ferramentas: Dividir cor e Exportar primeiro e em destaque (`TOOL_MAIN`); Texto, Esboço e Reparar ficam atrás do
    bloco "Mais" (`TOOL_MORE`, abre sozinho se uma delas estiver aberta). `<head>`: título, meta description e Open
    Graph/Twitter com a promessa; imagem `icons/og.png` (1200×630, exemplo dividido no próprio app) com endereço absoluto
    da VPS (WhatsApp exige). **Limite conhecido:** no celular o cartão de boas-vindas fica escondido pela barra lateral
    (resolvido na P3).
  - **P3 feita: celular e estados honestos.** `@media (max-width: 760px)` em app.css: vista 3D em cima com altura
    `minmax(260px, 48vh)`, painel embaixo rolando; botão "☰ Só 3D / Painel" (`#btn-panel`, só na tela estreita,
    `body.panel-off`, lembrado em `localStorage parte3d.panelOff`) dá a tela toda à vista; barra de cima só com ícones;
    textos quebram linha em vez de reticências; boas-vindas compactas. Botões Baixar 3MF/STLs, Selecionar todas e
    Excluir ficam desligados sem peça (Excluir também sem seleção; Baixar sem nada a exportar), com o motivo no `title`.
    Pinos: `makePart` guarda `pin` (vem do worker); `isLoosePin` olha a marca ou o nome. `pinsLeftOut(sel)` = pinos
    visíveis não selecionados com a mesma peça de origem (`baseOf`: nome antes do último ponto). "Só as selecionadas"
    leva esses pinos junto (`exportList().extraPins`, dito no status); `#export-count` no painel Exportar diz o que vai
    no arquivo; o resumo da lista avisa "Fora da seleção: N pino(s)". Desfazer/refazer (botões e atalhos, `historyStep`)
    escrevem "Desfeito/Refeito: a cena tem N peça(s)..." e fecham o aviso. Teste com o app num iframe de 375 px.
  - Sprint concluída e lançada na v0.9.0.
- **Corte por contorno (v0.12.0, pedido do Rick em 2026-12-17, recortando o chifre do elmo do Loki):** ferramenta
  "Contorno" na grade (painel `data-panel="contour"`).
  - Traçar: `viewer.setPaintMode(onContour)` (mesmo mecanismo do pincel: arrastar sobre a peça desenha, fora dela gira);
    Espaço segurado ou botão direito giram sem perder o traço (`viewer.spaceDown`). Cada soltar fecha um trecho; o
    próximo continua de onde parou. `viewer.setTrace` desenha na cor Filamento, afastado 0,15 mm pela normal, com a parte
    escondida apagada; o ponto inicial acende (amarelo Sol) a menos de 26 px na tela **e** com o traço fechado em 3D
    (`closableTrace`: fim a no máximo 15% do comprimento do começo; quem passa do começo também fecha, as pontas que
    sobram saem). Soltar aceso, ou "Fechar e cortar"/"Fechar e ver prévia" na barra (liga assim que fecha), fecha.
    O fim do traço tem um ponto branco; um trecho que recomeça longe dele (> 3 mm e > 5% do traço) avisa que a ligação
    passa reta por dentro. Desfazer/Ctrl+Z tira o último trecho enquanto traça; Esc ou trocar de ferramenta cancela.
  - Cortar (`OPS.contourCut` → `planContour`, `src/geo/contour.js`): **não é por faces** (numa casca oca o recorte
    sairia só com a pele de fora). O traço suavizado vira um polígono no plano de Newell dele (alargado 0,05–0,3 mm),
    extrudado numa coluna para o lado da protuberância (média das normais no traço; na dúvida, o lado que recorta
    menos), de pé sobre a **tampa** (`capSurface`, sólido de altura feito à mão em `heightSolid`, ∩ coluna).
    `whole.split(cortador)` (`splitByCutter`): o resto é o maior pedaço de fora; o recorte é o de dentro mais os
    pedaços de fora que não são o resto; poeira < 0,2 mm³ sai.
  - **Tampa (v0.13.0, teste do Rick no Loki):** a v0.12 punha um plano no ponto mais baixo do traço; numa base curva o
    plano aparava a placa (saia oval, lasca solta, recorte em 3 partes). Agora o padrão é **'curve'**: a tampa é a
    membrana de coordenadas de valor médio que passa pelo traço (`membrane` em contour.js, grade de 90 células), e o
    corte segue a curva da base. **v0.13.1 (Rick, 18/12, traço à mão no Loki):** só a membrana afundava na placa
    abaulada (num círculo, u²+v² é constante: o traço não diz o bojo) e o resto ficava com um bolso embaixo do colar.
    Agora `capContinuation`: membrana pelo traço + o "bojo" da quádrica (`fitQuadric`) ajustada no traço e na superfície
    logo fora dele (`surfaceAround`: vértices de cima numa faixa de 2–12 mm), limitado a ±30% do raio. Esfera com
    chifre, traço na esfera: o resto perdia 1.144 mm³ (bolso), agora < 150. **'flat'** (Tampa: Plana) continua possível, com **prévia do aparo** (vermelho:
    `recorte ∩ (cortador plano − cortador curvo)`, barato). A cauda usa **'ruled'** (reta na
    direção de deslizar, envelope de baixo do traço; `lowerEnvelope`).
  - **Encaixe** (painel: Nenhum / Pinos / Cauda de andorinha; preferências em `localStorage['parte3d.contour']`, à parte
    do Dividir cor). Pinos: `capSection` (triângulos do recorte sobre a tampa → seção 2D), `connectorPoints(..., surf,
    frames)` com cada pino perpendicular à tampa no ponto dele (`applyConnectors` aceita um sistema por pino),
    **v0.14.0:** lado fino (Loki: o pino de 5×12 não cabia em lugar nenhum, porque a parede do colar oco só dá ~2 mm) →
    `pinDepths`: se o pino simétrico não cabe, mede por bisseção (`halfFits`, 0,25 mm) quanto cabe de cada lado e põe
    pouco no fino (mín. 1,5 mm) e o resto no outro; furos e pino solto com esse comprimento; `info.shallow` diz qual peça
    é a fina (cubinho de sonda depois da face). Formatos no contorno: cilindro, **cavilha** (`dowel`: pontas chanfradas e
    rebaixo de ar/cola; furo cilíndrico via `holeShape`), quadrado, **hexagonal** (`hex`, 6 lados), triangular; cavilha e
    hexagonal também no corte por plano. O aviso do encaixe agora fica fixo no painel (`#contour-joint-warn`), não só
    na barra de status.
    quantidade escolhida ou automática, conferidos contra um recorte da peça em volta da face (rápido). Se não cabe,
    avisa e sugere (diâmetro que cabe, `inscribedRadius`, ou altura que cabe). Cauda (`planDovetail`): até 3 direções,
    trilho trapezoidal (largura 3–30, profundidade 1,5–10, ângulo 5–25°) no resto, canaleta com a folga no recorte,
    aberta de um lado, batente do outro; confere face contínua embaixo, parede em volta e que o recorte sai deslizando
    (para o lado do batente) sem bater no resto; senão avisa e sugere largura ou pinos.
  - **Prévia** (tampa plana ou com encaixe): fechar o traço calcula e mostra (aparo em vermelho, pinos/trilho em amarelo,
    `viewer.setContourPreview`); barra "Voltar ao traço / Cancelar / Cortar" ("Cortar sem encaixe" se não coube);
    mudar opções no painel refaz a prévia. O worker guarda o que a prévia calculou (`contourCache`, chave da peça,
    traço e opções) e o corte só aplica (0,5 s no Loki).
  - Pedaço que ficou de uma cor só sai com o filamento dessa cor (`paintOrFilament`, `unionPaint(..., uniform)`).
  - Desempenho (esfera de 1,96 milhão de triângulos): 5 s sem pintura, 7 s com pintura em tudo, com progresso e
    **Cancelar** no aguarde (`cancelAll` em client.js encerra o worker; nada muda). A grade de `unionPaint` passou a usar
    chave numérica (mais rápida para todos que a usam).
  - **Elmo do Loki real (v0.12.1, 2026-12-18):** o arquivo do Rick (148.400 triângulos, fechado, 224,3 cm³; está em
    `modelos/loki/`, fora do Git) é uma placa lateral do elmo com dois chifres. Os chifres são maciços (a casca é a
    placa). Traçado pela interface em 3 trechos, girando a vista: volta horizontal a z=145 dá recorte de 26,7 cm³; volta
    inclinada na base do chifre (perpendicular ao chifre) dá recorte de 44,8 cm³ + resto de 179,2 cm³, os dois fechados,
    tampa plana (214 vértices no plano), 1 pino com furo dos dois lados, cerca de 1 s. A soma bate com o original menos os furos.
  - **Corrigido no elmo (v0.12.1):** na borda da silhueta o raio passava raspando no chifre e acertava o elmo atrás
    (~100 mm), e o traço ia e voltava: recorte saía em 4 partes soltas (o app avisava). Agora um ponto que salta
    muito mais em 3D do que o mouse andou na tela é ignorado (`isTraceSlip` em contour.js, `pixelsPerUnit` no viewer);
    se o salto se repetir 6 vezes seguidas, era de propósito e entra.
  - **Loki com traço no pé do colar (v0.13.0, 2026-12-18):** traço "humano" gerado por raios em volta do chifre (o
    ponto mais baixo do lado do colar, onde ele encontra a placa curva) e desenhado pela interface em 8 trechos. Tampa
    curva: recorte 74 cm³, 71×70,5×122 mm (o Rick tinha 70,1×70,5×122,4 e 75,5 cm³), 1 peça, base limpa seguindo a
    placa, resto com a face oval lisa, os dois fechados; pino de 12 mm não cabe (a placa tem ~4 mm), o app sugere 6 mm,
    e com 6 mm sai 1 pino. Tampa plana: a prévia mostra 2,9 cm³ de aparo e avisa "3 partes soltas" (o defeito do Rick,
    agora visível antes). Cauda de andorinha: avisa que não tem por onde deslizar (a placa curva bloqueia) e sugere
    pinos. Tempo: prévia 8–16 s (a divisão na região densa do colar leva ~5–7 s), corte depois da prévia 0,5 s.
  - **Não testado:** traço feito à mão pelo Rick (aqui foi gerado), cauda de andorinha impressa de verdade, boneco de
    neve real (não está nesta máquina) e protuberância oca de verdade (a casca oca segue coberta pela esfera de 4 mm
    dos `tests`).
- **Sprint de celular (v0.11.0, 2026-12-17; sem roteiro escrito: auditoria em 375 e 360 px):**
  - barra de ações na vista (`#mode-bar`, `renderModeBar`) para os modos de tocar na peça: região do Dividir cor
    ("Separar região"/"Sair") e curva do corte/esboço ("Terminar"/"Apagar ponto"/"Cancelar"); antes só havia Espaço,
    Enter, Backspace e Esc, que não existem no celular. No celular a barra fica no alto da vista, no PC embaixo;
  - abrir uma ferramenta na tela estreita rola só a lista lateral até o painel (`openTool`, `NARROW`; `scrollIntoView`
    rolava a página e escondia a barra de cima);
  - `busy()` deixa a `.sidebar` `inert` enquanto processa (no celular o aguarde cobre só a vista: dava para tocar
    Dividir duas vezes);
  - `@media (pointer: coarse), (max-width: 760px)`: alvos de toque de 44 px (topo, abas de mesa, botões, campos, linhas
    e ícones da lista, checkboxes de 22 px, cores dos filamentos); topo compactado, logo que encolhe e menor abaixo de 400 px para
    caber em 360 px sem rolar de lado.
  - Celular de verdade (2026-12-17, usuário): girar e zoom com dois dedos e baixar o 3MF/zip funcionam.
- **Sprint 2B "fluxo guiado e segurança do trabalho" (pedido em 2026-12-17, lançado como v0.10.0; não mexer na identidade
  nem na lógica de divisão/exportação):** muita coisa já vinha do 2A (pergunta substituir/adicionar ao abrir arquivo, aviso
  de memória com Cancelar, cena só trocada depois de o arquivo novo ser conferido). O 2B acrescenta:
  - botão Exemplo (e os atalhos das boas-vindas/tela vazia) com a cena ocupada pergunta o mesmo (`askSceneMode`);
    "Adicionar à cena" põe o exemplo à direita, com as cores encaixadas por `mergeFilaments` (mesma fusão do arquivo);
  - aviso de cópias diz quantas entraram, quantas ficaram de fora e o motivo;
  - aguarde com tempo decorrido (`#busy-wait`): depois de 15 s diz que não travou; depois de 90 s sugere falta de memória;
  - painel Filamentos com explicação e botão "Filamento N" que põe o filamento nas peças selecionadas (`useFilament`;
    peças pintadas ficam como estão, com aviso);
  - checkbox "Criar pinos de encaixe" logo acima do Dividir (vale também para a região clicada), guardada em
    `localStorage['parte3d.colorPins']`, padrão marcada. Desmarcada: sem pinos e sem furos (`conn.enabled=false`) e a
    mensagem diz "Sem pinos de encaixe". **Não existe divisão automática ao importar**: o Dividir é sempre pelo botão
    ou pela região clicada.
- **Sprint 2A "identidade CapiMaker e faltas do reteste" (pedido em 2026-12-17; publicado no mesmo dia, depois de o
  usuário aprovar as capturas):**
  - Marca: variáveis em `:root` de app.css (`--pantanal` #0F3D3E fundo, `--agua` #2EC4B6 destaque/seleção/progresso,
    `--filamento` #FF7A1A ação primária, `--sol` #FFD23F aviso, `--capivara`, `--nuvem` cartões claros; texto só branco
    ou Pantanal). `--stripes` = as três faixas (logo, barra de progresso, `.sub-title`). Fontes Baloo 2 (títulos) e
    Nunito (interface) pelo Google Fonts com `display=swap`; sem internet cai na fonte do sistema. Logo "Parte" + selo
    "3D" laranja + faixas. Vista 3D com fundo Pantanal (viewer.js). Favicon `icons/favicon.svg` e ícones do app com as
    faixas; `icons/og.png` com mascote + faixas + promessa. Fontes dessas imagens em `tools/marca/*.html`, regerar com
    `node tools/marca/gerar.mjs` (servidor local ligado).
  - Mascote: `icons/marca/mascote-oficial.png` (512), `mascote-256.png` e `mascote-160.png`, recortados em círculo a
    partir de "Avatar de Capivara com Óculos Brilhantes.png" (Downloads do usuário). **Confirmar com o usuário que é o
    mascote oficial**; se não for, trocar os três arquivos (mesmos nomes) e rodar `tools/marca/gerar.mjs`.
  - Boas-vindas (`#welcome`, cartão Nuvem com mascote à esquerda, faixas, slogan) só na cena vazia antes da primeira
    peça; depois, a tela vazia pequena `#empty` (classe `.empty-state`; `.empty` já é usada na lista de peças).
  - Importação: `ask()` (main.js) é o diálogo da marca (`<dialog id="ask">`), no lugar do `confirm()`. Cena ocupada:
    Cancelar / Adicionar / Substituir. Adicionar mantém os filamentos da cena e renumera as peças novas (cor igual
    reaproveita filamento, senão entra no fim; `paint.fil` também é renumerado) e explica no status. Arquivo > 15 MB:
    pergunta antes ("Abrir mesmo assim" / "Cancelar"). Cópias: `load3MF` também conta `model_instance` das mesas do
    Bambu (o boneco de neve tinha 6 instâncias e um `<item>` só); falta de cópia vira aviso e entra no status.
  - Textos: `pl(n, um, vários)` e `pv(...)` para plural de verdade; "divisa" virou "junção". Nomes na lista e na
    vista: `displayName`/`friendlyBase` (tira extensão e "3d model", `GLOSSARIO` inglês→português, senão "Peça N");
    `part.name` interno não muda (exportação igual). Contador: `itemsText` ("4 itens selecionados (3 peças + 1 pino)");
    os pinos gerados pelo Dividir cor entram na seleção. Dividir cor desligado sem seleção (`#colorsplit-hint`); erro
    vermelho antigo some quando a seleção muda. Botão desligado com o mesmo cinza em todos.
  - Cor lilás do azul: era o brilho laranja da seleção (`emissive 0x6a3500`) somado ao azul; agora `SEL_GLOW` cinza
    neutro. Legenda `#fil-legend` (canto de cima à direita) mostra as cores dos filamentos e avisa quando a cor vem da
    paleta (`filament.auto`), não do arquivo; a lista mostra o filamento (F1, F2...) de cada peça.
  - "Invoice maker": não existe no código nem no HTML servido pela VPS (idêntico ao repositório); vem de fora do app
    (extensão ou ferramenta do navegador de quem testou). Há teste que falha se aparecer "invoice" na página.
- **Dividir por cor para produção (v0.8.0)**, método padrão "Peças para montar" (`method: 'producao'` em `colorsplit`;
  manchas e divisas em `src/geo/colorparts.js`, montagem em `splitPieces` no worker):
  - `findPatches` separa as manchas (inclusive pelas junções em T do pincel), absorve as menores que o limite e mede quanto
    cada uma dá a volta na peça (`blocked`). Menos de 5% = **embutido** (profundidade escolhida; embutido dentro de embutido
    fica mais raso); o resto = **bloco inteiro**. A maior mancha é o corpo. Cada mancha é uma peça (cor 4-1, cor 4-2...).
  - `separationField`: numa grade (0,2 a 0,35 mm ou mais), cada ponto é da mancha cuja pele está mais perto. Quinas para dentro
    são resolvidas pela bissetriz das normais; contorno plano vira face plana (`flatten`); `relax` alisa a divisa presa no
    contorno; `isoMesh` gera a malha fechada. A folga é a mesma superfície deslocada.
  - Ordem: embutidos (juntos), depois blocos das pontas para o centro. Cada peça sai do modelo original e o corpo é cortado
    uma vez só no fim (tirar do modelo inteiro é o passo caro). Pinos no fim (`interfaces`, `holeFits`), paralelos à direção
    de montagem, conferidos nas duas peças.
  - Tigela multicor (852 mil triângulos pintados): 18 peças, 5 pinos, de 1,5 a 6 min conforme a memória livre do PC (antes não terminava). Conferido
    com booleanas: todas fechadas, sem pedaço solto, nenhuma invade a outra. **Ainda não impresso.**
  - O método antigo continua como "Casca fina" (`method: 'casca'`, o padrão da op para os testes antigos).
- **Modelo grande real (STL de 1,93 milhão de triângulos, figura de 52×59×43 mm, em `modelos/obj1.stl`, fora do Git):**
  abre em ~22 s (conserto automático refaz 25 730 triângulos; o original tinha 265 mil arestas com mais de 2 faces e
  777 triângulos degenerados; volume 17,64 → 17,94 cm³). Corte manual com 2 pinos e número: 17 s. "Ajustar à
  impressora" numa mesa de 30 mm (21 blocos, pinos e números): 63 s. 3MF Bambu de 21 MB em 6 s, reabre igual.
  **Corrigido:** o "Ajustar" com número gravado abortava o WASM (`Aborted()`) nesse modelo, porque `sectionIslands`
  copiava a malha inteira (`man.transform`) a cada tentativa de tamanho de letra e só liberava no fim. Agora a cópia é
  liberada na hora (`free()` no worker), e cada bloco já cortado de novo também (`fit`). Teste com esfera de 359 mil
  triângulos.
- **Barra lateral (U2/U3):** ordem Arquivo (compacto: área de abrir + botão "Exemplo" na mesma linha), Ferramentas,
  painel da ferramenta escolhida, Peças (lista, totais, Selecionar todas/Excluir; o resto em "Mais opções"), Impressora
  (recolhida, nome e mesa no título). Sem números nos títulos.
- **Menu de ferramentas em blocos (U2/U3):** grade de 4 colunas × 3 linhas (ícone próprio em SVG + nome curto; o nome
  completo no `title`): Ajustar, Cortar, Pinos, Pintar, Dividir cor, Filamentos, Tamanho, Montar, Texto, Esboço,
  Reparar, Exportar. Cada painel de ferramenta tem `class="panel tool" data-panel=...` e começa
  escondido; o bloco mostra só aquele painel, logo abaixo da grade (rola a barra até ela), e fecha os outros clicando no
  título deles (assim os efeitos de abrir/fechar continuam: pré-visualização do corte, modo pintura, carimbo, encostar
  faces). Clicar de novo no bloco, ou no título do painel, fecha. "2. Impressora" começa recolhida e mostra a
  impressora e a mesa no título.
- **Mesas do "+" no desfazer:** `state.extraPlates` entra no retrato do histórico (`snapshot` em `state.js`); "+" e
  "×" fazem `commit({ extraPlates })` e avisam no status. A mesa ativa não conta mais para o número de mesas: se ela
  some num desfazer, a vista volta para "Todas".
- **Abas de mesa (U3):** quadradinho com o número da mesa (laranja na ativa) + quantas peças; "Todas" mostra quantas
  mesas. Número no chão maior e mais claro (30% da mesa). "Todas" enquadra mais de perto e um pouco mais inclinado.
- **Mesas em grade, numeradas, com abas (U1):** as mesas da cena ficam numa grade de 2 colunas (`PLATE_COLS`, vão de
  20 mm): mesa 0 na origem, 1 à direita, 2 embaixo da 0... Toda conta de mesa passa por `plateCenter`/`plateIndexAt`/
  `plateOf` (`transform.js`): organizar, cópias, dividir por cor, exportar (`platePlacements`) e o desenho. A vista
  desenha todas as mesas usadas com o número grande no canto de trás à direita; embaixo da vista, abas "Todas",
  "Mesa N (peças)" e "+": a aba enquadra a mesa (Todas = quase de cima), destaca em laranja e vira o destino de
  "Organizar"/cópias; duplo clique seleciona as peças da mesa; "+" cria mesa vazia (× remove a última vazia). Projeto
  Bambu/Orca com várias mesas abre com cada mesa do arquivo na mesa de mesmo número. O enquadramento agora considera a
  proporção da vista (vista estreita afasta a câmera).
- **App instalável e offline (I4):** `manifest.webmanifest` + ícones (`icons/`) + `sw.js`. O service worker guarda
  na instalação a página, os módulos de `src/` (lista `APP`) e as bibliotecas do CDN (lista `CDN`, versões fixas);
  arquivos do app vêm da rede primeiro (push na VPS aparece na hora) e do cache sem rede; o CDN vem do cache primeiro.
  Botão "⤓ Instalar" aparece no topo quando o navegador oferece instalação. Conferido no Chrome sem janela: com o
  servidor derrubado, a página recarregou pelo cache (33 arquivos) e o exemplo abriu e rodou no worker (504 320 mm³).
  O painel de navegador do Claude não aceita service worker (erro ao registrar até com o servidor do Python): teste o
  offline no Chrome. `tools/serve.ps1` agora responde HEAD e não cai num pedido com erro.
  **Instalado num Chrome de verdade (2026-12-15, Windows):** o botão "Instalar" apareceu, o usuário instalou e o app
  abriu em janela própria.
- **Aviso de pino atravessado (I3):** o corte (manual e "Ajustar à impressora") devolve onde ficaram os pinos
  (`pinSites`: centro, eixo, raio do furo, meio comprimento); as peças guardam isso em `part.pins`, no lugar de montagem
  como `home` (seguem mover/girar/deitar). Ao posicionar um corte novo, o painel mostra em vermelho quantos pinos o plano
  atravessa (`pinsCrossed`), e o status do corte repete o aviso. Conferido no exemplo: metade A a 3 mm do corte antigo →
  aviso de 2 pinos; no meio, nada; depois de girar 90° em Z, o aviso acompanha.
- **Volume e peso (I2):** cada peça mostra na lista o peso maciço (g) e, ao passar o mouse, o volume; abaixo da lista,
  o total das selecionadas (ou de todas). Volume pela soma dos tetraedros (`meshVolume`, guardado por peça); material
  (PLA, PETG, ABS, ASA, TPU, PC, Nylon) escolhido no painel Peças e guardado no navegador. Exemplo: 504,3 cm³, 625 g de PLA.
  É o peso com 100% de preenchimento: a peça impressa pesa menos (o app não sabe as paredes e o preenchimento do slicer).
- **Testes automáticos no GitHub (I1):** a cada push na `main` o GitHub Actions roda a página de testes num Chrome sem
  janela (`.github/workflows/testes.yml` + `tools/run-tests.mjs`, sem npm). Na máquina: `node tools/run-tests.mjs`
  com o servidor ligado (64 testes, ~12 s neste PC).
- Abrir STL, OBJ e 3MF; 3MF do Bambu Studio/OrcaSlicer/Creality Print/Orca-Flashforge (pintura `paint_color`,
  filamento por objeto e parte, cores dos filamentos), PrusaSlicer (`slic3rpe:mmu_segmentation`, volumes) e
  3MF padrão (basematerials/colorgroup, unidades, componentes em outros arquivos, transformações).
- Partes modificadoras/negativas dos slicers são ignoradas.
- Projeto com várias mesas (Bambu/Orca): o nome da peça mostra a mesa de origem ("Mesa 3 · ...").
- Leitura rápida de 3MF grande: as malhas são lidas por varredura de texto, sem DOM (24 MB: de 9,6 s para 2 s).
- Validação de malha fechada ao abrir, com **conserto automático** de defeitos pequenos (arestas usadas por
  1, 3 ou 4 triângulos, buracos) e botão ⚕ "Reparar" por peça.
- Peça pintada usa como filamento principal a cor de **maior área** (antes usava o padrão do objeto).
- **Conectores como no Orca (v0.16.0):** um quadro só (`#conn-editor`, levado por `mountConnEditor` para a
  `.conn-slot` do painel aberto: Corte, Ajustar ou Pinos; escolha em `localStorage['parte3d.conn']`). **Tipo**
  (`connUI.kind`): Nenhum / Preso (`plug`, pino preso num lado) / Solto (`dowel`, furo nos dois e pino separado) /
  Pressão (`snap`: preso, com fenda do meio à ponta e ressalto em losango perto da ponta; o furo tem o sulco no mesmo
  lugar, `snapDims` pelo raio do pino e pela distância ao plano). **Formato** círculo/quadrado/hexágono/triângulo;
  **Estilo** reto / cônico (afina até 60%, só preso) / chanfrado (pontas chanfradas e rebaixo de ar e cola; furo reto).
  Profundidade = quanto entra em cada peça (comprimento = 2×). "Pôr com o mouse" (só no Corte): clique na seção põe,
  arrastar move (`markerPoint`, plano do conector), botão direito tira, roda muda o tamanho; os marcadores têm o
  formato de verdade, girados como no worker (base de `basis`). `halfConnector(shape, r, len, loose, o)` faz tudo;
  `applyConnectors` decide preso/solto por `kind`. No Contorno: Encaixe = Pino solto / preso / de pressão / Cauda;
  formato e estilo; preso fica no lado raso e entra no fundo (sem o aviso de "entra só X mm"). `conn-shape: 'dowel'`
  antigo = círculo chanfrado.
- **Mexer nas peças como num fatiador (v0.15.0, pedido do Rick: "tão funcional como o Orca"):** barra na tela à
  esquerda (`#gizmo-bar`): **Mover** (M, o arrastar de sempre), **Girar** (R: três anéis em volta da seleção,
  `viewer.setRotateGizmo`/`onRotateDrag`/`previewRotate`; arrasto soma o ângulo aos pedaços, passo 1°, Shift 15°, Alt
  0,1°; a prévia gira o `group` em torno do pivô em `applyExplode`; ao soltar, `rotateGroup` em transform.js gira as
  peças juntas e desce o conjunto até Z = 0), **Face** (D: clique numa face → `alignDownMatrix(normal)`), **Organizar**
  (A). Painel Tamanho: eixo X/Y/Z + passos ±1/±5/±15° + ângulo digitado; posição X/Y do centro a partir do canto da
  mesa e escolha da mesa ("Nova" cria) → `moveSelectionTo`. Arrastar a peça e soltar na aba de uma mesa
  (`plateTabAt`, abas com `data-plate`) manda para ela. Setas: 1 mm (Shift 10 mm). Esc volta ao Mover.
- **Arrastar peças e grade de encaixe (C6):** arrastar com o botão esquerdo uma peça selecionada move todas as
  selecionadas na mesa (plano horizontal na altura do ponto clicado; sem mexer = clique normal; peça não selecionada =
  câmera gira). "Grade de encaixe" (painel Peças: 1, 2, 5 ou 10 mm, guardada no navegador) faz o canto mínimo X/Y da
  seleção cair na grade (Alt solta), arredonda a posição da seta do plano de corte e desenha a mesa nesse passo, a partir
  do centro. Mover é rígido: a posição de montagem (`home`) continua valendo. Conferido no exemplo: canto (−100, −35) →
  (−70, −30) com grade de 10 mm.
- **Esboço numa face (C9):** caixa "Desenhar numa face" no painel Esboço; "Desenhar esboço" pede um clique na peça,
  a câmera vai para a frente da face (`faceCamera`, `Viewer.lookFrom`) e o desenho fica no plano dela. Somar/peça nova
  sai da face para fora; tirar entra na peça (normal invertida). Conferido no exemplo: quadrado de 10 mm no topo da
  base, tirar 5 mm → −500 mm³.
- **Animação do corte (C8):** depois do corte manual ou por curva, as partes (menos pinos soltos) se afastam e voltam
  em 1 s (seno de 0 a π), só na tela: no corte por plano, cada uma para o seu lado da normal; na curva, na direção do
  seu centro (`splitDirections` em `cutplane.js`, `Viewer.animateApart`). Distância = 12% da diagonal da peça (5 a
  40 mm). Caixa "Animar o corte" no painel Corte manual. Conferido no exemplo: metades a ±25,8 mm no meio, 0 no fim.
- **Grupos de peças (C7):** "Agrupar" (2 ou mais selecionadas) dá um número de grupo (`part.group`, G1, G2... na
  lista); clicar numa peça do grupo seleciona o grupo todo (Ctrl liga/desliga o grupo inteiro), então arrastar move
  todas juntas. "Desagrupar" tira as selecionadas. A malha não muda (a peça é copiada com o grupo, mesmo id).
- **Número da peça na tela (B7):** cada peça mostra por cima o mesmo número da lista (etiqueta HTML projetada no topo
  da peça a cada quadro; acompanha a vista explodida; laranja = selecionada; clicar no número seleciona). Caixa
  "Números das peças na tela" no painel Peças (fica guardada no navegador).
- Perfis de impressora (Bambu, Creality, Flashforge, Prusa e outras, mais personalizada), salvos no navegador.
- Ajustar à impressora (grade de cortes, testa girar 90°), corte manual com inclinação e pré-visualização.
- **Corte manual com alças na tela (C1):** seta laranja empurra o plano ao longo da normal; bolinhas azul (A) e verde (B)
  inclinam (giram em torno do ponto do plano; até 60°). Os controles do painel acompanham. Contas em `src/geo/cutplane.js`.
  **Pinos "onde eu clicar"** (caixa "Escolher onde ficam os pinos"): a seção do corte aparece em amarelo por cima da
  peça (op `section` do worker, recalculada 200 ms depois que o plano para); clique põe um pino, clique no pino tira,
  roda do mouse sobre o pino muda a largura (0,5 mm por passo, 1 a 50 mm, sem dar zoom). No corte, esses pinos
  substituem os automáticos; cada um é conferido em 3D e o que não couber fica de fora, com aviso. Conferido no exemplo:
  3 pinos clicados (um a 1,5 mm da borda), 2 cortados com 5 e 5,5 mm, 1 avisado.
- **Corte por curva desenhada (C2):** no painel Corte manual, "Desenhar curva" (clique põe ponto, arrastar desenha à mão
  livre, duplo clique/Enter termina, Backspace apaga, Esc cancela). A curva fica num plano pelo centro da peça, de frente
  para a câmera, e corta a peça inteira na direção do olhar (parede azul na tela). Aberta: as pontas são prolongadas em
  linha reta e a peça se divide em lado esquerdo/direito (região fechada por um arco longe da peça, `src/geo/curvecut.js`);
  terminando perto do começo (3% do tamanho), fecha e recorta o miolo. "Suavizar a curva" (Chaikin, 3 passos) vem ligado.
  Op `curvecut` no worker: prisma da região ∩ peça e peça − prisma; a pintura vai para o lado certo. Conferido no exemplo
  pintado com uma onda vista de cima: volumes somam exatamente o original (504 320 mm³) e a pintura se divide (864 + 246).
- **Texto, formas e bordas (C3)**, painel novo: texto (fonte Droid Sans), cubo, cilindro, cone e esfera, aplicados
  clicando na peça ("Aplicar clicando na peça"): de frente para a superfície no ponto clicado, com o texto de pé como se
  vê na tela (direita da câmera projetada no plano). Modos: alto relevo/sólido (unido; enterra até 2 mm para não ficar
  solto em superfície curva), baixo relevo/furo, e peça separada encostada (forma − peça, filamento seguinte, para
  imprimir em outra cor ou juntar depois). Op `stamp`; a pintura que continua na superfície é mantida (`keepPaint`
  com `unionPaint`). **Bordas:** arredondar (esfera) ou chanfrar (octaedro, 45°) as bordas externas por abertura
  morfológica com soma de Minkowski (op `roundEdges`). Conferido: cubo de 20 mm com raio 2 dentro de 1% da fórmula;
  no exemplo, texto "ABC" de 12 mm na face da frente (31 × 12 mm, pintura mantida).
- **Montar e soldar (C4)**, painel novo. Cada peça criada por corte, ajuste, divisão por cor, corte por curva,
  texto/forma ou bordas guarda `home` (posições dos vértices no lugar de montagem; `makePart` descarta se o número de
  vértices mudar; escala zera). "Montar de volta" acha o movimento rígido atual → home (`rigidFit`, 3 vértices + conferência)
  e põe a peça lá. "Encostar faces clicando": 1º clique numa face plana da peça parada (contorno vermelho), 2º na face da
  que se move; `faceMatch` vira a normal, junta os centros e procura o giro (72 ângulos + refino) que alinha os contornos.
  "Soldar num modelo multicor" monta (se der) e une sem os pinos soltos (op `union`, que agora diz quantas partes
  soltas sobraram). Conferido no exemplo: dividir por cor (deita e espalha nas mesas) → montar → soldar volta com o
  mesmo volume (504 320 mm³) e as mesmas áreas por cor; metade de um corte com pinos girada em X e Z volta pela face
  com erro de 0,02 mm.
- **Esboço e reconstrução (C5)**, painel novo. "Desenhar esboço" usa o mesmo desenho do corte por curva (sempre
  fechado), num plano pelo centro da peça selecionada (ou do alvo da vista) de frente para a câmera. **Extrudar**: altura,
  torção (°), topo em % da base, para os dois lados; **girar**: ângulo, eixo = vertical da tela no ponto mais à esquerda.
  Vira peça nova, soma ou tira da peça selecionada (op `sketch`). **Reconstruir por voxels** (op `voxelize`): amostra
  dentro/fora nos centros de uma grade (cruzamentos por coluna Z, paridade), borra 3×3×3 *n* vezes ("Suavizar") e refaz a
  malha com `levelSet`; fecha furos, junta pedaços que se cruzam e arredonda (é o caminho para arredondar peças grandes).
  As cores passam para a malha nova pelo triângulo pintado mais perto. Medido no exemplo: voxel 1 mm, 7,4 s, 226 mil
  triângulos, volume 503 120 (original 504 320); voxel 0,7 mm, 15,6 s, 459 mil. **Suavizar fronteira de cor** (painel
  Pintar, raio em mm; op `smoothPaint` no worker): subdivide perto da fronteira (bisseção da aresta maior) e faz voto da
  maioria por área num raio; manchas e dentes menores que o raio somem. No exemplo (fronteiras já lisas): 4,5 s com r = 1.
- Conectores: pino solto (furo dos dois lados) ou pino fixo; até 2 pinos por "ilha" da seção, recuados da parede.
  Cada posição é **conferida em 3D**: o furo (mais 1 mm de parede) tem de ficar inteiro dentro do material, para
  não vazar pela lateral em superfícies curvas. Se nenhum pino couber, a tela avisa.
- Formatos de pino: cilindro, prisma quadrado e triangular (não giram), pirâmide (sempre fixa). Ajuste justo/padrão/folgado,
  pinos por área (até 9 por face), número da junta gravado nas duas faces (fonte Droid Sans, baixada do CDN),
  peça de teste de folga.
- **Pintar no app** (painel "Pintar"): pincel em esfera (mm; atalhos [ e ]), preencher por ângulo de borda, faixa de
  altura, apagar. Funciona em peça sem cor (STL). Cada pincelada é um passo de desfazer. Raio do mouse acelerado
  com BVH (`three-mesh-bvh`). Medido: modelo de 1,5 milhão de triângulos, ~85 ms por movimento do mouse
  (árvore montada uma vez, ~1 s); no exemplo, ~15 ms.
- Dividir por cor (cada cor vira uma casca sólida com a profundidade escolhida; a cor de maior área vira o corpo).
  Manchas de cor desprezíveis (< 1 mm² ou 0,1% da área) são absorvidas pelo corpo, em vez de virar peça-lixo.
  **Só a região clicada** (caixa "Escolher a região clicando"): a mancha conectada da mesma cor fica contornada
  em vermelho e o Espaço separa só ela; o resto da peça continua com a pintura das outras manchas.
  **Encaixe:** "Folga do encaixe" deixa um vão uniforme (dos lados e no fundo) entre cada peça de cor e o corpo:
  o corpo e as cores seguintes subtraem prismas alargados pela folga. "Pino entre a peça de cor e o corpo" põe
  pinos fixos no fundo das manchas planas (normais a menos de 10° da média), com furo no corpo conferido em 3D;
  manchas curvas (B9) recebem pino onde a superfície é quase plana no tamanho do pino (normais a menos de 20° da
  normal local, no raio do furo + parede), ao longo da normal local; o furo e o pino descem a "flecha" da superfície
  convexa para não vazar da casca. Sem lugar, aviso. Exemplo (folga 0,2): 4 pinos, 2 na esfera e 2 na torre, 1,4 s.
  O dividir por cor agora descarta lascas de volume zero (antes a torre e o corpo do exemplo vinham com 16 cada). Medido: mancha de 50 mm², folga 0,2 → vão de 17 mm³ (fórmula: 15).
  **Área de contato sem folga (%) (B8):** com folga > 0, um miolo no meio de cada mancha (cilindro ao longo da normal
  média, raio escolhido por amostras para cobrir essa % da área, altura cobrindo a mancha toda) fica sem vão: a peça de
  cor encosta no corpo ali e o vão fica só nas bordas. Conferido: topo de cubo 20 mm, folga 0,3: vão 120 / 60 / 0 mm³
  com 0 / 50 / 100%; exemplo (folga 0,2): 1 323 / 613 / 1,5 mm³.
  **Depois de dividir** (padrão): cada peça é deitada na maior face do fecho convexo e vai para uma mesa da sua
  cor, à direita das mesas já ocupadas (mesa k em X = k·(largura+20)). Na região clicada o resto fica no lugar e
  as regiões já separadas são reorganizadas junto. "Dividir no lugar" deixa tudo onde estava. Exemplo: 3 peças em
  3 mesas (F1, F2, F3), 0,9 s no total.
- **Juntar peças num modelo pintado** (painel Dividir por cor; usa as selecionadas ou todas): o inverso de dividir.
  A cor de cada peça vira pintura do modelo único; "Unir" faz o mesmo. Medido: exemplo dividido e juntado volta com
  as mesmas áreas por cor; vindo de um 3MF (coordenadas com 4 casas), diferença de 0,07%.
- Unir, separar partes soltas, vista explodida, enquadrar seleção (botão ou tecla F), desfazer/refazer, filamentos editáveis.
- **Tamanho e posição:** medidas em mm ou escala % (proporção travada), girar 90° em X/Y/Z, deitar na maior face
  plana (fecho convexo), cópias, encher a mesa com cópias, organizar em mesas sem sobrepor.
- **Malha:** relatório (furos, arestas com 3+ faces, faces invertidas, área zero, pedaços soltos) com bordas
  abertas em vermelho na tela; remover pedaços pequenos; simplificar para N% dos triângulos (urso 97 mil: 3 a 9 s).
- **Exportar 3MF no formato Bambu Studio / OrcaSlicer** (padrão do seletor): projeto com a pintura em `paint_color`
  (inclusive a feita no app e a de peças refeitas por corte/divisão), filamento por peça, cores, tamanho da mesa e
  uma mesa do projeto para cada mesa da cena (se alguma peça estiver fora, distribui de novo). Conferido no
  OrcaSlicer 2.4 pela linha de comando: pintura (áreas iguais até 0,001 mm²), cores e mesas voltam iguais.
  Exemplo pintado: 53 ms; modelo de 1,5 milhão de triângulos com 213 mil pintados: ~10 s, 20 MB, ida e volta exata.
- Exportar 3MF padrão (peças distribuídas em mesas, cores via basematerials, sem pintura) e STLs em .zip.
- Console do navegador: `window.__parte3d` dá acesso a `state`, `viewer`, `printer` e `run` (depuração).

**Verificado no navegador** (Chromium, Windows):
- Exemplo embutido: ajustar para A1 mini com pinos, corte inclinado com pino fixo, dividir por cor.
- **Arquivo real** do MakerWorld/Bambu Studio 2.8 (urso de tricô de Natal, 3 mesas, 6 partes, 250 mil triângulos,
  chapéu pintado): abre em ~3,5 s, chapéu consertado automaticamente, cortes no urso em X/Y/Z com pinos (99% dos furos
  dentro do material, ~2 s cada), exportar 3MF e reabrir com as cores certas.
- **Arquivo real do Creality Print 7.3** (Pokéball de um bug público do CrealityPrint no GitHub, 7 mesas, 9 objetos,
  33 partes, 760 mil triângulos, 4 filamentos `#RRGGBBAA`): abre em ~5 s sem correção nenhuma; mesas, nomes e
  filamento de cada parte (herdado do objeto quando a parte não tem) conferem com o arquivo. O formato é o do Bambu;
  a única novidade é o atributo `face_property="3"` em alguns triângulos, que não é cor e é ignorado.
- **Arquivo real multicor** (tigela de Natal, formato Bambu, 14 MB, 4 cores, 852 mil triângulos, todos pintados; PC do
  serviço, `modelos/original.3mf`): abre em ~12 s com as cores certas; exportar em 3MF Bambu (9 s, 11 MB) e reabrir volta
  com as mesmas cores, áreas e triângulos. Antes dava "Maximum call stack size exceeded" (pintura inteira passada para
  `Math.max(...)`; agora `maxFilament` em `mesh.js`).
- **3MF exportado aberto no Bambu Studio 2.9.2 (Windows, 2026-12-16):** exemplo pintado, Pokéball (33 peças, 7 mesas)
  e pote do Flash Studio (22 peças, 5 mesas), exportados pelo botão do app. **Achado grave, corrigido:** com `id="1"` em
  todos os `3D/Objects/object_N.model`, o Bambu Studio trocava as malhas entre as peças (cascas no lugar de pinos, peças
  "Exterior"/fora da mesa); o próprio Parte3D reabria certo porque acha a malha pelo caminho. Agora o id da malha é o
  número do objeto (único no projeto, como o Bambu grava) e a parte do `model_settings` usa o mesmo id. Depois da
  correção: geometria, cores, pintura e mesas iguais ao app; mesa 1 do Pokéball fatiou (4 filamentos, 88,7 g, 12 h 18 min).
  Também: o `project_settings` ganhou `printer_settings_id`/`print_settings_id` ("Parte3D · impressora"),
  `filament_settings_id` ("Parte3D PLA"), `filament_type` e `filament_density` do material escolhido (antes o peso do
  fatiamento dava 0 g e o aviso de "predefinição personalizada" vinha com nome vazio). O aviso continua (é de qualquer
  perfil que não é do sistema). Testado: nomes de perfil do sistema ("Bambu Lab A1 mini 0.4 nozzle") tiram o aviso, mas o
  Bambu passa a usar a mesa da impressora no lugar da do arquivo. Nome sugerido ao exportar = nome do arquivo aberto.
- **Arquivo real do Flash Studio 2.4.2 (Orca-Flashforge)** (pote e tampa de um bug público do Orca-Flashforge no
  GitHub, Creator 5 Pro, 5 mesas, 17 objetos, 22 partes, 333 mil triângulos): **falhava** e foi corrigido. O
  `model_settings.config` usa `<slic3rpe:shape>`/`<slic3rpe:text>` (texto gravado) sem declarar `xmlns:slic3rpe`; o
  navegador recusava o XML e perdia nomes, filamentos, mesas e o tipo das partes. `declarePrefixes` (`threemf.js`)
  declara na raiz os prefixos usados sem declaração. Partes `negative_part` agora vão em `part.negatives` e o
  `validate` do worker as subtrai ao abrir (antes da distribuição nas mesas): as 5 tampas com "PLA" gravado perdem
  7,1 mm³ cada. O Application do arquivo diz "BambuStudio-02.06.00.51"; o Flash Studio só aparece em
  `slice_info.config` (`OrcaSlicer-Version` 2.4.2) e no `printer_model`. Abre em ~2,7 s.

Arquivos de teste ficam em `modelos/` (ignorada pelo Git: não vão para o repositório público).
PC do serviço (`Desktop\Parte3D\parte3d`): `modelos/urso.3mf`, `modelos/original.3mf` (a tigela multicor) e os scripts de medição
`bench.js` (tempo e peças do dividir por cor), `fit.js` (peças abertas, soltas ou que se invadem) e `view.js` (galeria e seções),
importados no console do app. Nada disso vem no `git pull`: leve a pasta `modelos/` por pendrive ou nuvem privada. PC Usuario-PC: o urso ainda não foi copiado; há `modelos/grande.3mf` (1,5 milhão de
triângulos, sem cor), usado para medir o desempenho do pincel. Em outra máquina, copie os arquivos antes de testar.

**Limitações conhecidas:**
- O 3MF padrão não leva a pintura (só o formato Bambu/Orca leva). O PrusaSlicer (`mmu_segmentation`) ainda não.
- Juntar só reconstrói o modelo se as peças estiverem montadas no lugar (depois de "Dividir no lugar" ou num 3MF
  de peças montadas). Peças já espalhadas pelas mesas por cor viram um modelo com pedaços soltos.
- Juntar peças com folga do encaixe (B3) deixa o vão como cavidade interna.
- Grupos (C7): não vão para o 3MF exportado; peças novas criadas por corte, divisão etc. não herdam o grupo da peça
  de origem.
- Área de contato (B8): o miolo é redondo e fica no meio da mancha; numa mancha comprida ou que dá a volta na peça (ex.:
  a torre do exemplo, topo + lados), a % vale pela área medida no plano da normal média, então é aproximada.
- O 3MF do Bambu/Orca é montado na página (não no worker): em modelos grandes a tela fica parada uns 10 s.
- Ainda não aberto na interface do Bambu Studio (só no OrcaSlicer, pela linha de comando). O projeto não traz o
  perfil da impressora: o slicer usa o perfil selecionado e o tamanho de mesa gravado.
- "Casca fina" depois de muita pincelada fica mais lenta: cada triângulo pintado vira um prisma (exemplo com um
  traço largo: 5 s, contra 0,4 s sem o traço). O reagrupamento no fim da pincelada já reduz isso em ~4×.
- Em cortes sucessivos, o app avisa (I3) mas não impede que um corte novo atravesse um pino anterior. O aviso só vale
  para peças que guardam a posição de montagem (simplificar, reparar etc. perdem) e não para o corte por curva.
- Dividir por cor (produção): leva 1 a 2 min em modelos de ~850 mil triângulos e vários minutos se o PC estiver sem memória
  livre. Peças embutidas muito pequenas (garras e brilhos de ~2 mm) saem certas mas são difíceis de imprimir: o app avisa.
  Divisa muito curva pode ficar sem pino ou com aviso de que pode travar. Embutido em superfície côncava pode ter parede
  levemente em contra-saída.
- O método "Casca fina" ainda trava em modelos muito pintados (um prisma por triângulo).
- Os perfis de impressora usam o volume anunciado pelo fabricante; confira na sua máquina.
- Peças de um projeto com várias mesas chegam nas posições das mesas do Bambu (espalhadas); use "Enquadrar" (F).
- Peças com paredes finas (ex.: o braço do urso) podem não receber pino nenhum; a tela avisa.
- Deitar depois de dividir custa uma operação `layflat` por peça: ~6 s numa peça de 1,5 milhão de triângulos.
- Uma peça de cor com várias manchas soltas é deitada como um bloco só (não separa as manchas antes).
- C1: as alças não giram junto com a vista explodida; a seção amarela é desenhada por cima de tudo (some enquanto o
  plano se move). Pinos escolhidos valem só
  para a peça em que foram clicados e somem ao trocar a seleção. Em peça muito grande a seção leva ~1 a 2 s.
- C2: o corte por curva não põe pinos nem grava o número da junta (a face é curva). As pontas da curva seguem a direção
  do último trecho: numa curva que termina inclinada, o prolongamento sai inclinado (a parede azul mostra onde vai).
  A curva é sempre "através" na direção do olhar; um corte que muda de direção em profundidade fica para o esboço (C5).
- C3: arredondar/chanfrar é lento (soma de Minkowski no manifold: ~6 ms por triângulo com esfera de 8 lados; exemplo de
  1 110 triângulos: 6,5 s; com 16 lados, 19 s). Por isso usa 16 lados só até 300 triângulos e recusa peças com mais de
  20 mil (sugere Simplificar). Arredonda todas as bordas externas (não escolhe aresta) e some com detalhes menores que o
  raio. Não há pré-visualização da forma antes do clique (Ctrl+Z desfaz). Texto só com a fonte embutida.
- C4: a posição de montagem só existe para peças feitas no app (um 3MF de peças separadas já chega montado ou não).
  Simplificar, reparar e remover pedaços perdem a posição guardada. Encostar faces só serve para faces planas; em seção
  simétrica (ex.: retângulo sem pinos) o giro pode sair 180° trocado. Soldar não põe os pinos soltos de volta: os furos
  viram vazios internos (pino fixo fica, porque faz parte da peça).
- C5: sem "Desenhar numa face", o plano do esboço é de frente para a câmera, pelo centro da peça/vista. Numa face (C9),
  o plano é o tangente no ponto clicado (numa face curva, o esboço fica plano) e a vista explodida precisa estar em 0;
  o eixo do giro é sempre a vertical da tela no ponto mais à esquerda; o esboço não fica editável depois de criado.
  Voxels: limite de 8 milhões de voxels (pede voxel maior), detalhes menores que o voxel somem, e cada triângulo novo
  pega a cor do triângulo pintado mais perto (a fronteira fica em degrau do tamanho do voxel; use Suavizar fronteira).
  Suavizar fronteira aumenta o número de triângulos da pintura perto da fronteira (orçamento de 600 mil) e usa bisseção
  simples, que o 3MF exporta aproximando pela árvore do slicer.

## Próximos passos (em ordem)
Meta: ter tudo o que o split3mf.com oferece. A tabela de comparação completa está em [docs/ROADMAP.md](docs/ROADMAP.md).
Fases A (oficina, v0.3.0), B (cores, v0.4.0) e C (edição, v0.5.0) feitas, com os pendentes de B e C fechados na v0.6.0.
A v0.7.0 trouxe a infraestrutura (I1–I4) e o visual novo (U1–U3, aprovado pelo usuário); a v0.7.1 corrige o estouro de
memória do "Ajustar" com número gravado em modelos de milhões de triângulos; a v0.7.2 põe as mesas do "+" no desfazer. a v0.7.3 corrige a
abertura de 3MF com muita pintura; a v0.8.0 refaz o dividir por cor para produção; a v0.8.1 corrige a leitura de 3MF do Flash Studio (Orca-Flashforge) e recorta as peças negativas; a v0.8.2 corrige a troca de malhas do 3MF exportado no Bambu Studio; a v0.9.0 fecha a sprint "robustez e primeira impressão" (importação sem falha silenciosa, porta de entrada, celular); a v0.10.0 traz a identidade CapiMaker (2A) e o trabalho protegido com pinos opcionais (2B); a v0.11.0 deixa o app usável pelo toque; a v0.12.0 traz o corte por contorno; a v0.13.0 faz a tampa dele seguir a curva e traz a prévia e os encaixes (pinos e cauda de andorinha). Próximo:
0. **v0.23.3 publicada (película):** o usuário testar: Contorno rápido em volta de um poste ou cilindro → cortar → nada sobra em volta.
0. **v0.23.2 publicada (prévia da cauda):** o usuário testar: Contorno no chifre do Loki → cauda de andorinha → mudar a largura.
0. **v0.23.1 publicada (Dividir cor mais rápido):** o usuário testar: Propor partes no Loki com 8 partes → cortar.
   A v0.23.0 (pino a pino no Ajustar) já foi testada e aprovada pelo usuário (2026-12-29).
0. **v0.22.0 publicada (pino a pino no Dividir cor):** o usuário testar: Exemplo → Dividir cor → "Ver e editar os encaixes",
   arrastar o pino, mudar para Preso, "Dividir". Depois o mesmo no Propor partes com o Loki.
0. **O usuário testa** a v0.21.0 (relatório e cena guardada) e as anteriores ainda não testadas: v0.20.0 (pino a pino),
   v0.19.0 (Mesa), v0.18.0 (Seguir o sulco) e v0.17.0 (Propor partes). A ordem combinada em 2026-12-21 terminou. Em
   aberto: imprimir um pino de pressão e uma cauda de andorinha.
0. **v0.19.0 publicada (Mesa):** o Rick testar: selecionar uma peça, Tamanho → Deitar na melhor face, ver o critério
   e trocar de face na lista; escalar pela altura (ex.: 200 mm) e ver o antes/depois; abrir o 3MF no Flash Studio e
   fatiar. (v0.18.0 Seguir o sulco e v0.17.0 Propor partes também esperam o teste.) Depois seguir a ordem combinada:
   Encaixe individual por pino, relatório da importação + cena guardada no navegador. Ideia em aberto: margem padrão
   maior (10 mm) ou aviso da saia do fatiador para peças quase do tamanho da mesa.
0. **v0.16.0 publicada (conectores como no Orca):** o Rick testar o quadro novo no Corte (pôr, arrastar, botão direito)
   e imprimir um pino de pressão de 5 mm com folga 0,2 em PLA para ver se entra e trava (o ressalto é de ~0,6 mm; se
   ficar duro demais, diminuir em `snapDims`). Conferir também girar pelos anéis e mandar para outra mesa (v0.15.0).
1. **v0.14.0 publicada (pinos na parede fina, formatos de pino):** o Rick confirmou o corte certo pela curva e pela
   mesa na v0.13.1; falta ele ver os pinos no Loki (agora 1 pino de 5 mm: ~1,75 mm na parede do colar e ~9 mm no outro
   lado), imprimir um hexagonal e uma cavilha e conferir no fatiador; imprimir uma cauda de andorinha num teste simples
   (chifre de 28 mm numa esfera, como no teste) para ver se desliza e trava em PLA com folga 0,15. Reteste com o boneco de neve (21,8 MB; não está nesta máquina): 13 peças + 3 pinos
   + argola em 4 mesas, aviso de 6 cópias, Dividir com e sem pinos e exportações. No celular de verdade (v0.11.0) girar, zoom
   e baixar já foram confirmados; falta a região clicada pela barra e a prévia no WhatsApp.
1. **Imprimir e montar** peças do "Dividir por cor" novo (folga de 0,15 mm, pinos) na AD5X, Bambu e Creality e ajustar os
   padrões de folga com o resultado.
   Para começar: só o gorro vermelho (cor 2-3) e a faixa branca dele (cor 4-11) da tigela multicor, na AD5X.
   Na tela, a tigela dá 18 peças, 5 pinos, 1 divisa sem pino, 1 encaixe que pode travar e 9 peças com menos de 2,5 mm
   (garras, brilhos): aumentar "Ignorar manchas menores que" deixa essas na cor vizinha.
2. (Opcional) Tirar o aviso de "predefinição personalizada" no Bambu Studio: para impressoras Bambu, gravar os nomes de perfil do sistema (ex.: "Bambu Lab A1 mini 0.4 nozzle", "0.20mm Standard @BBL A1M") quando a mesa do app for a da impressora. Abrir no Bambu Studio também a tigela dividida.
3. Deixar o "Dividir por cor" mais rápido em PC com pouca memória: cerca de metade do tempo é `separationField` (o campo na grade).

## Como está organizado (resumo)
- `index.html` + `css/app.css`: interface.
- `src/main.js`: liga a interface ao estado, ao visualizador e ao worker.
- `src/state.js`: peças, filamentos, seleção, desfazer/refazer.
- `src/viewer.js`: cena 3D (three.js).
- `src/io/`: leitura (STL/OBJ/3MF, pintura) e exportação.
- `src/geo/worker.js`: operações de geometria com manifold-3d (WASM), fora da tela.
- `src/geo/transform.js`: escala, giro, deitar na face, organizar na mesa (funções puras).
- `src/geo/font.js`: contornos de texto (fonte typeface.js) para gravar números.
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
- 2026-12-29 · PC Usuario-PC (Windows) · v0.23.3: Corte por contorno não deixa mais película em parede reta (hugSurface). 130 testes.
- 2026-12-29 · PC Usuario-PC (Windows) · v0.23.2: Prévia da cauda de andorinha mais rápida e contas do traço guardadas entre prévias. 128 testes.
- 2026-12-29 · PC Usuario-PC (Windows) · v0.23.1: Dividir cor e Propor partes mais rápidos (Loki em 8 partes: 43 → 18 s), com as mesmas peças. 126 testes.
- 2026-12-29 · PC Usuario-PC (Windows) · v0.23.0: Encaixe pino a pino no Ajustar à impressora (op fitplan) e pinos por par de blocos, que nenhum outro corte atravessa. 125 testes.
- 2026-12-28 · PC Usuario-PC (Windows) · v0.22.0: Encaixe pino a pino no Dividir cor, na região clicada e no Propor partes (ops colorplan e jointCheck). 123 testes.
- 2026-12-28 · PC Usuario-PC (Windows) · Testes: limite de 150 s por teste e aviso de onde parou, depois de uma trava intermitente no CI.
- 2026-12-28 · PC Usuario-PC (Windows) · v0.21.2: Prévia do contorno ~9x mais rápida no Loki (booleana no sistema da tampa, paredes em pé; tampa calculada uma vez). 121 testes.
- 2026-12-28 · PC Usuario-PC (Windows) · Conferência da v0.21.1: o usuário fatiou as 3 mesas do Exemplo no Flash Studio, sem erro.
- 2026-12-27 · PC Usuario-PC (Windows) · v0.21.1: 3MF sem saia (`skirt_loops: '0'`): some o erro "caminho fora da placa" no Flash Studio com peça de 200 mm na AD5X. 120 testes.
- 2026-12-27 · PC Usuario-PC (Windows) · v0.21.0: Relatório da importação e Fechar malha honesto (meshHealth, orientFaces, importreport.js), cena guardada no navegador com cena anterior e Resetar tudo (scenestore.js, scenekeeper.js). 120 testes.
- 2026-12-27 · PC Usuario-PC (Windows) · v0.20.0: Encaixe individual por pino na prévia do corte (pins.js, jointeditor.js, ops `cutPlan` e `pinCheck`): arrastar, girar, medidas, formato D e retângulo, inverter, encurtar para caber, vista separada; corrige pino por migalha da face. 115 testes.
- 2026-12-27 · PC Usuario-PC (Windows) · v0.19.0: Mesa: critério do deitar (layflat.js: contato, altura, suporte, opções para trocar, aviso de pouco apoio), escala pela altura/maior lado com antes/depois, aviso de peça maior que a mesa, margem da borda no Organizar, G92 E0 no 3MF (some o erro ao abrir no Flash Studio). 110 testes.
- 2026-12-22 · PC Usuario-PC (Windows) · v0.18.0: Seguir o sulco no contorno (snapToGroove em segment.js, op `snapTrace`, traço verde na prévia, distância ajustável). 108 testes.
- 2026-12-21 · PC Usuario-PC (Windows) · v0.17.0: Propor partes por sulco (segment.js, op `segment`, contador −/+, juntar, subdividir, travar, cortar pelo Dividir cor com tudo em blocos). 106 testes.
- 2026-12-19 · PC Usuario-PC (Windows) · v0.16.0: conectores como no Orca (tipo preso/solto/pressão, formato, estilo reto/cônico/chanfrado, pôr/arrastar/botão direito na seção), no Corte, Ajustar, Pinos e Contorno. 104 testes.
- 2026-12-19 · PC Usuario-PC (Windows) · v0.15.0: mexer nas peças como no Orca (anéis de giro, ajuste fino em graus, posição e mesa no painel, soltar na aba da mesa, deitar na face clicada, setas e atalhos M/R/D/A). 102 testes.
- 2026-12-18 · PC Usuario-PC (Windows) · Contorno v0.14.0: pino com fundo diferente em cada lado (base/parede fina), formatos cavilha e hexagonal (também no corte por plano), aviso do encaixe fixo no painel. 101 testes.
- 2026-12-18 · PC Usuario-PC (Windows) · Contorno v0.13.1: a tampa curva continua a superfície em volta do traço (quádrica da placa + membrana), sem o bolso na base abaulada que o Rick achou no Loki. 100 testes.
- 2026-12-18 · PC Usuario-PC (Windows) · Contorno v0.13.0: tampa seguindo a curva (membrana pelo traço) por padrão, tampa plana com prévia do aparo, encaixe Nenhum/Pinos/Cauda de andorinha com prévia e avisos, cache prévia→corte, fechar passando do começo, ponto do fim e aviso de retomada longe. Loki: base limpa. 99 testes.
- 2026-12-18 · PC Usuario-PC (Windows) · Corte por contorno no elmo do Loki real: chifre cortado reto e inclinado, peças fechadas, tampa plana; corrige traço que escorregava pela borda da silhueta para o fundo (isTraceSlip). v0.12.1, 95 testes.
- 2026-12-17 · PC Usuario-PC (Windows) · Corte por contorno e v0.12.0: traço sobre a superfície com giro no meio, corte por coluna (atravessa casca oca, tampa plana), pinos com folga configurável, Cancelar no aguarde, grade da pintura mais rápida. 94 testes.
- 2026-12-17 · PC Usuario-PC (Windows) · Registra o teste do usuário no celular: zoom com dois dedos e download do 3MF/zip funcionam na v0.11.0.
- 2026-12-17 · PC Usuario-PC (Windows) · Registra o teste do usuário num celular de verdade: girar com dois dedos funciona na v0.11.0.
- 2026-12-17 · PC Usuario-PC (Windows) · Corrige barra de cima mais larga que a tela no Chrome do Linux (CI): logo encolhe e fica menor até 400 px. 89 testes.
- 2026-12-17 · PC Usuario-PC (Windows) · Sprint de celular e v0.11.0: barra de botões para região e curva (sem depender de teclado), painel aberto rola até aparecer, painel travado durante o processamento, alvos de toque de 44 px, topo cabe em 360 px. 89 testes.
- 2026-12-17 · PC Usuario-PC (Windows) · Sprint 2B e v0.10.0: Exemplo pergunta substituir/adicionar/cancelar, aviso de cópias com quantas ficaram de fora e por quê, aguarde que mostra o tempo e sugere falta de memória, painel Filamentos explicado e com troca do filamento da peça, checkbox "Criar pinos de encaixe" lembrada, versão 0.10.0 (cache v3). 88 testes.
- 2026-12-17 · PC Usuario-PC (Windows) · Sprint 2A: identidade CapiMaker (cores, fontes, faixas, mascote, favicon, Open Graph), boas-vindas e tela vazia com mascote, plural de verdade e "junção", nomes legíveis, importação que pergunta (substituir/adicionar, arquivo grande), cópias do Bambu nas mesas, Dividir desligado sem seleção, contador de itens com pinos, desligado cinza, brilho de seleção neutro e legenda de filamentos. 87 testes. Publicado depois de o usuário aprovar as capturas e o mascote.
- 2026-12-17 · PC Usuario-PC (Windows) · Lança a v0.9.0 (sprint "robustez e primeira impressão": P1, P2 e P3). 85 testes.
- 2026-12-17 · PC Usuario-PC (Windows) · Sprint P3: layout de celular (vista 3D com altura mínima, painel recolhível "Só 3D"), botões sem peça desligados, pinos entram junto em "Só as selecionadas" com contagem visível, status no desfazer/refazer. 85 testes.
- 2026-12-17 · PC Usuario-PC (Windows) · Sprint P2: porta de entrada (boas-vindas com a promessa e o exemplo, selo de privacidade, caminho 1-4 no alto da barra, Dividir cor/Exportar em destaque e Texto/Esboço/Reparar atrás de "Mais", meta description e Open Graph com icons/og.png). 84 testes.
- 2026-12-16 · PC Usuario-PC (Windows) · Sprint P1: importação nunca falha em silêncio (cena anterior preservada, mensagem com causa e o que tentar, aviso de memória, worker recriado depois de cair, aviso de cópias). 83 testes.
- 2026-12-16 · PC Usuario-PC (Windows) · v0.8.2: 3MF exportado abre certo no Bambu Studio (id único por malha), peso no fatiamento e nome do arquivo exportado. 80 testes.
- 2026-12-16 · PC Usuario-PC (Windows) · 3MF exportado aberto no Bambu Studio 2.9.2: corrigida a troca de malhas (id único por malha), perfis com nome do Parte3D e densidade (peso no fatiamento), nome do arquivo exportado. 80 testes.
- 2026-12-16 · PC Usuario-PC (Windows) · v0.8.1: leitura de 3MF do Flash Studio (Orca-Flashforge) corrigida e peças negativas recortadas ao abrir. 78 testes.
- 2026-12-16 · PC Usuario-PC (Windows) · 3MF real do Flash Studio 2.4.2 (Orca-Flashforge): corrigido o XML com prefixo `slic3rpe` sem declaração (perdia nomes, filamentos e mesas); peças negativas (texto gravado) são recortadas ao abrir. 78 testes.
- 2026-12-15 · PC do serviço (Windows) · Só documentação: próximos passos e arquivos de teste revisados para continuar no PC de casa; a pasta do projeto neste PC passou a ser `Desktop\Parte3D\parte3d`.
- 2026-12-15 · PC do serviço (Windows) · v0.8.0: "Dividir por cor" refeito para produção (embutidos, blocos inteiros, divisas lisas e planas, pinos conferidos, avisos). 77 testes.
- 2026-12-15 · PC do serviço (Windows) · v0.7.3: abrir 3MF com centenas de milhares de triângulos pintados não estoura mais a pilha (`maxFilament`). Primeiro modelo multicor real testado; "Dividir por cor" nele é lento demais (próximo passo). 73 testes.
- 2026-12-15 · PC Usuario-PC (Windows) · Testado um 3MF real do Creality Print 7.3 (Pokéball, 7 mesas, 33 partes): abre certo sem mudar o leitor. Teste novo com o mesmo formato (cores #RRGGBBAA, face_property, filamento herdado, mesas). 72 testes.
- 2026-12-15 · PC Usuario-PC (Windows) · v0.7.2: mesas criadas com "+" (e removidas com "×") entram no desfazer/refazer. 71 testes.
- 2026-12-15 · PC Usuario-PC (Windows) · PWA conferido no Chrome do usuário (v0.7.1): service worker ativo, 33 arquivos em cache, botão Instalar; instalado e aberto em janela própria.
- 2026-12-15 · PC Usuario-PC (Windows) · Mesas criadas com "+" (e removidas com "×") entram no desfazer/refazer (`state.extraPlates`). 71 testes. v0.7.1 conferida na VPS (70/70).
- 2026-12-14 · PC Usuario-PC (Windows) · v0.7.1: correção do abort do WASM no "Ajustar" com número gravado em modelos muito grandes. 70 testes; correção conferida na VPS (70/70).
- 2026-12-14 · PC Usuario-PC (Windows) · Teste com STL real de 1,93 milhão de triângulos: abrir, cortar, ajustar e exportar ok; corrige abort do WASM no "Ajustar" com número gravado (cópias da malha liberadas na hora, `free()`). 70 testes. v0.7.0 conferida na VPS (69/69).
- 2026-12-14 · PC Usuario-PC (Windows) · v0.7.0: infraestrutura (testes no GitHub Actions, volume e peso, aviso de pino atravessado, app instalável e offline) e visual novo (mesas em grade com abas, ferramentas em blocos, barra mais curta). 69 testes; U3 conferido na VPS (69/69).
- 2026-12-14 · PC Usuario-PC (Windows) · U3: ajustes do visual pedidos pelo usuário: Ferramentas logo após Arquivo, Peças com "Mais opções", blocos 4×3 menores, Filamentos e Exportar viram blocos, abas de mesa compactas com número, número no chão maior. 69 testes. U2 conferido na VPS (69/69).
- 2026-12-14 · PC Usuario-PC (Windows) · U2: menu de ferramentas em grade de blocos com ícones (um painel de cada vez); Impressora recolhida com o nome no título; teste da vista com várias mesas. 69 testes. U1 conferido na VPS.
- 2026-12-14 · PC Usuario-PC (Windows) · U1: mesas em grade de 2 colunas, todas desenhadas e numeradas, abas de mesa embaixo da vista (Todas, Mesa N, +); projeto Bambu de várias mesas abre mesa a mesa. 68 testes.
- 2026-12-14 · PC Usuario-PC (Windows) · I4: app instalável e offline (manifesto, ícones, `sw.js`, botão Instalar); `serve.ps1` aceita HEAD. 67 testes.
- 2026-12-14 · PC Usuario-PC (Windows) · I3: aviso quando o plano de corte atravessa pinos de um corte anterior (`pinSites`, `part.pins`, `pinsCrossed`). 66 testes.
- 2026-12-14 · PC Usuario-PC (Windows) · I2: volume e peso (maciço) de cada peça e total, com escolha do material. 65 testes. I1: primeira execução no GitHub Actions passou (64 testes, 7 s).
- 2026-12-14 · PC Usuario-PC (Windows) · I1: testes automáticos no GitHub Actions (Chrome sem janela, `tools/run-tests.mjs` sem dependências). v0.6.0 conferida na VPS (64/64).
- 2026-12-14 · PC Usuario-PC (Windows) · v0.6.0: pendentes da Fase B (número na tela, área de contato, pinos em manchas curvas) e restos da Fase C (grade de encaixe, grupos, animação do corte, esboço numa face). 64 testes; C9 conferido na VPS (64/64).
- 2026-12-14 · PC Usuario-PC (Windows) · C9: esboço numa face escolhida (clique na face, câmera de frente, tirar entra na peça). 64 testes. Fase C sem pendências.
- 2026-12-14 · PC Usuario-PC (Windows) · C8: animação do corte (as partes se afastam ao longo da normal e voltam; também no corte por curva). 63 testes.
- 2026-12-14 · PC Usuario-PC (Windows) · C7: grupos de peças (agrupar/desagrupar; clique seleciona o grupo; `pickWithGroup`, `groupParts` em `state.js`). 62 testes.
- 2026-12-14 · PC Usuario-PC (Windows) · C6: arrastar peças selecionadas na mesa com grade de encaixe (1 a 10 mm; também na seta do corte; grade da mesa no passo). 61 testes. B9 conferido na VPS (60/60).
- 2026-12-14 · PC Usuario-PC (Windows) · B9: pinos em manchas curvas no dividir por cor (`curvedPins`, normal local e flecha); descarta lascas de volume zero (`dropSlivers`). 60 testes. B7 e B8 conferidos na VPS.
- 2026-12-14 · PC Usuario-PC (Windows) · B8: área de contato sem folga (%) no encaixe entre cores (`contactCore` no worker). 59 testes.
- 2026-12-14 · PC Usuario-PC (Windows) · B7: número de cada peça na tela (igual ao da lista; clique seleciona; caixa para esconder). 58 testes. v0.5.0 conferida na VPS (57/57).
- 2026-12-14 · PC Usuario-PC (Windows) · v0.5.0: Fase C (edição) completa (C5 conferido na VPS, 57/57) — alças e pinos clicados no corte, corte por curva, texto/formas/bordas, montar e soldar, esboço, voxels e suavizar fronteira de cor. 57 testes.
- 2026-12-14 · PC Usuario-PC (Windows) · C5: esboço extrudado/girado (torção, topo, dois lados; nova, soma ou tira; op `sketch`), reconstrução por voxels com suavização e cores (op `voxelize`), suavizar fronteira de cor no worker (`smoothBoundary`, `split2`; op `smoothPaint`). 57 testes. C4 conferido na VPS (54/54).
- 2026-12-14 · PC Usuario-PC (Windows) · C4: montar de volta (posição `home` por peça, `rigidFit`), encostar faces clicando (`planarPatch`, `faceMatch`) e soldar num modelo multicor. 54 testes. C3 conferido na VPS (51/51).
- 2026-12-14 · PC Usuario-PC (Windows) · C3: texto 3D e formas aplicados clicando na peça (relevo, furo ou peça separada; op `stamp`), arredondar/chanfrar bordas (Minkowski, op `roundEdges`, limite de 20 mil triângulos). 51 testes. C2 conferido na VPS (48/48).
- 2026-12-14 · PC Usuario-PC (Windows) · C2: corte por curva desenhada na tela (aberta divide em dois lados, fechada recorta; suavizar; op `curvecut`, `curvecut.js`). 48 testes. C1 conferido na VPS (46/46).
- 2026-12-14 · PC Usuario-PC (Windows) · C1: alças do plano de corte na tela (seta move, bolinhas inclinam; `cutplane.js`) e pinos "onde eu clicar" na seção (op `section`, largura pela roda, `conn.points` no corte). 46 testes. v0.4.0 conferida na VPS (44/44).
- 2026-12-14 · PC Usuario-PC (Windows) · v0.4.0: Fase B (cores) completa — pincel, região clicada, encaixe entre cores, deitar/organizar por cor, 3MF do Bambu/Orca com pintura, juntar peças num modelo pintado. 44 testes.
- 2026-12-14 · PC Usuario-PC (Windows) · B6: juntar peças num modelo pintado (union guarda a cor por runOriginalID, descarta folhas de volume zero); corrige exportação Bambu que desmontava peças empilhadas. 44 testes. B5 conferido na VPS (40/40).
- 2026-12-14 · PC Usuario-PC (Windows) · B5: exportar 3MF no formato Bambu/Orca (pintura via `painttree.js`, filamentos, cores, mesas da cena, tamanho da mesa); compactação nível 1. Conferido no OrcaSlicer 2.4 (CLI). 40 testes. B4 conferido na VPS (37/37).
- 2026-12-14 · PC Usuario-PC (Windows) · B4: depois de dividir por cor, deita cada peça e organiza uma mesa por cor (`arrangeByFilament`, `platesUsed`); opção "Dividir no lugar". 37 testes. B3 conferido na VPS (36/36).
- 2026-12-14 · PC Usuario-PC (Windows) · B3: folga do encaixe entre peças de cor e corpo (prismas alargados) e pino automático em manchas planas. 36 testes. B2 conferido na VPS (33/33).
- 2026-12-14 · PC Usuario-PC (Windows) · B2: dividir por cor só na região clicada (contorno vermelho, Espaço confirma). 33 testes. B1 conferido na VPS (32/32).
- 2026-12-14 · PC Usuario-PC (Windows) · B1: painel "Pintar" (pincel em esfera com subdivisão e reagrupamento, preencher por ângulo, faixa Z, apagar), raio acelerado com three-mesh-bvh 0.8.3. Máquina preparada (clone em `C:\Projetos\parte3d`). 32 testes.
- 2026-12-14 · PC do serviço (Windows) · v0.3.0, Fase A completa: tamanho e posição (escala, giro, deitar, cópias, encher a mesa, organizar), diagnóstico de malha com bordas abertas na tela, remover pedaços, simplificar. Tabela de comparação com o split3mf no ROADMAP. 28 testes.
- 2026-12-14 · PC do serviço (Windows) · Fase A (paridade com o split3mf), parte 1: formatos de pino, ajuste justo/padrão/folgado, pinos por área, número da junta gravado, peça de teste de folga. Em andamento: tamanho/posição, diagnóstico de malha.
- 2026-12-14 · PC do serviço (Windows) · Corrige comando de exemplo no docs/DEPLOY.md.
- 2026-12-14 · PC do serviço (Windows) · VPS passa a se atualizar sozinha: timer systemd confere o GitHub a cada minuto.
- 2026-12-14 · PC do serviço (Windows) · Publicado na VPS Oracle em https://parte3d.geniusnexx.duckdns.org (nginx:alpine atrás do Caddy existente). Procedimento em docs/DEPLOY.md. 20 testes passando lá.
- 2026-12-14 · PC do serviço (Windows) · v0.2.0: primeiro teste com arquivo real (urso do MakerWorld, Bambu Studio 2.8). Leitura de 3MF 5x mais rápida, conserto automático de malha, mesa de origem no nome, enquadrar seleção, pinos conferidos em 3D (não vazam), manchas de cor desprezíveis ignoradas, cor principal da peça pintada corrigida. 20 testes.
- 2026-12-14 · PC do serviço (Windows) · Repositório público criado no GitHub, GitHub Pages ligado, links registrados aqui e no README.
- 2026-12-14 · PC do serviço (Windows) · Projeto criado: v0.1.0 com abrir/cortar/ajustar/conectores/dividir por cor/exportar, testes, documentação e fluxo Git entre máquinas.
