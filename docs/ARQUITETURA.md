# Arquitetura

## Visão geral

```
index.html ── src/main.js ──┬── src/state.js        peças, filamentos, seleção, histórico
                            ├── src/viewer.js       cena three.js (Z para cima)
                            ├── src/printers.js     perfis de impressora
                            ├── src/io/load.js      STL / OBJ  ─┐
                            │   src/io/threemf.js   3MF        ─┼─ src/io/paint.js (pintura do slicer)
                            ├── src/io/export.js    3MF (padrão e Bambu/Orca) / STL / zip
                            │   src/io/painttree.js pintura do app → paint_color por triângulo
                            ├── src/geo/painttools.js  pincel, preencher, faixa Z (edita a pintura)
                            ├── src/geo/colorparts.js  manchas de cor e divisas entre peças (dividir por cor para produção)
                            └── src/geo/client.js ──(postMessage)──▶ src/geo/worker.js ── manifold-3d (WASM)
                                                                      src/geo/mesh.js (utilitários sem dependência)
```

- **Sem build.** Os módulos são carregados direto pelo navegador. `index.html` tem um *import map* para `three`,
  `three/addons/`, `three-mesh-bvh` (raio acelerado para o mouse acertar a peça e o pincel) e `fflate`.
  O worker não enxerga o import map, então usa URLs completas.
- **Worker de geometria.** Toda operação pesada roda em `worker.js`, para a tela não travar. O worker é sem estado:
  recebe a malha, devolve malhas novas. A memória do WASM é liberada no fim de cada operação (`track()` +
  `withCleanup()`).

## Modelo de dados

```js
peça = {
  id, name, hidden,
  positions: Float32Array,   // x,y,z por vértice (mm)
  indices:   Uint32Array,    // 3 por triângulo
  filament:  1..N,           // filamento principal
  paint: null | {            // "pele" colorida da superfície, independente da topologia
    tris: Float32Array,      // 9 números por triângulo
    fil:  Uint8Array,        // filamento de cada triângulo
  },
}
```

A **pintura é uma cópia da superfície** (subdividida como o slicer gravou), separada da malha. Assim, a malha pode
ser refeita pelo manifold (que renumera tudo) sem perder as cores. Em cortes, a pintura é filtrada pelo lado do
plano (centroide de cada triângulo).

As peças são **imutáveis**: operações criam peças novas e chamam `commit()`, que guarda o estado anterior no histórico
(até 50 passos). Desfazer é só trocar a lista de peças.

## Operações do worker

| op | entrada | saída |
|---|---|---|
| `validate` | malha | malha limpa, volume |
| `repair` | peça | malha soldada (tolerância 0,01 mm) |
| `cut` | peça, normal, offset, conectores (`conn.points` = pinos escolhidos) | 2 metades + pinos, `skipped` |
| `section` | peça, normal, offset | lâmina fina da seção (para desenhar e clicar) + área |
| `curvecut` | peça, pontos 3D, normal (olhar), fechada? | 2 peças (dentro/fora da região), volumes |
| `stamp` | peça, ferramenta (texto/forma), modo, ponto, normal, direita da tela | peça nova (ou peça separada), variação de volume |
| `roundEdges` | peça, raio, round/chamfer | peça com bordas arredondadas/chanfradas |
| `fit` | peça, mesa, margem, girar?, conectores | blocos + pinos, contagem por eixo |
| `colorsplit` | peça pintada, profundidade | 1 peça por filamento |
| `union` | peças | 1 peça (pintura pela cor de cada peça), `pieces` = partes soltas |
| `decompose` | peça | partes soltas |
| `example` | (nada) | peça de demonstração pintada |

### Conectores
A seção do corte é obtida girando a peça para que a normal do plano vire o eixo Z e usando `slice()`.
A seção é recuada (`offset` negativo) em *raio + folga + parede*; o que sobra são as regiões onde cabe um pino.
Em cada ilha: 1 pino perto do centro, ou 2 pinos afastados se a ilha for grande (evita que a peça gire).

### Corte manual na tela (`src/geo/cutplane.js` + `setCutHandles` no viewer)
O plano é eixo + posição + inclinações A e B: normal = e_eixo + tan(A)·e_o1 + tan(B)·e_o2. A alça A fica no plano na
direção e_o1 − tan(A)·e_eixo e se move no plano vertical de normal e_o2 (assim só A muda): o ponto acertado pelo
mouse dá A = atan(−d_eixo / d_o1). A seta usa o ponto da reta da normal mais perto do raio do mouse; empurrar s mm
muda a posição em s / n_eixo.

### Encaixes editados na prévia (`src/geo/pins.js`, `src/jointeditor.js`, ops `cutPlan` e `pinCheck`)
Cada pino é uma ficha com as próprias medidas. A prévia guarda no worker a peça, um pedaço em volta da face e a seção;
`pinCheck` confere uma ficha contra isso (booleana do furo, sem e com 1 mm de parede). O sólido volta no sistema do pino
(z = normal da face), então arrastar só muda a matriz na tela; a conferência chega logo depois e troca a cor.

### Corte por curva (`src/geo/curvecut.js` + op `curvecut`)
Os pontos (3D, num plano de frente para a câmera) vão para o sistema (u, v, n) do worker, com n = direção do olhar.
Curva aberta: as pontas são prolongadas ao longo do primeiro/último trecho até 2 raios fora da peça, e o polígono
fecha pelo lado esquerdo com um arco anti-horário de raio grande (do ângulo da ponta final ao da inicial); isso vale
também para curvas que voltam para trás (em U). Curva fechada: o próprio polígono. O polígono é sempre deixado
anti-horário (o manifold 4.0 só preenche esses), extrudado através da peça e usado em `intersect`/`subtract`.

### Texto, formas e bordas (`stamp`, `roundEdges`)
A ferramenta é montada num sistema local com z = 0 na superfície e +z para fora (`surfaceFrame`: u = direita da tela
projetada no plano tangente, v = n × u, então o texto fica de pé para quem olha). Sólido: de −min(max(h,1),2) a h e
unido; furo: de −h a +0,5 e subtraído; peça separada: ferramenta − peça (encaixa na superfície). A pintura é refeita
com `unionPaint` (fica o que continua sobre a malha nova). Bordas: abertura morfológica (M ⊖ S) ⊕ S, com S = esfera
(arredondar) ou octaedro (chanfrar). Custo proporcional aos triângulos da peça × vértices de S.

### Montar e soldar (`src/geo/assemble.js`)
`part.home` = posições dos vértices no lugar de montagem (mesma ordem). Peças novas herdam por `homeFor(base, pos)`
em `src/main.js` (leva as posições novas pelo movimento base → home). Movimentos rígidos só transformam vértices, então
`rigidFit(atual, home)` recupera o movimento com 3 vértices bem espalhados e confere em ~64 outros (falha = forma mudou).
`planarPatch` cresce a face clicada pelos vizinhos coplanares (normal a < 1°). `faceMatch`: gira a normal da face móvel
para o oposto da fixa, junta os centros (por área) e escolhe o giro em torno da normal que minimiza a distância média
entre os vértices das duas faces (nos dois sentidos), por busca em 5° e refino por bisseção.

### Esboço, voxels e fronteira de cor (`sketch`, `voxelize`, `smoothPaint`)
Esboço: os pontos 3D da curva estão num plano; o worker monta a base u = direita da tela, n = para o observador,
v = n × u e passa o contorno para 2D (anti-horário). Extrudar: `CrossSection.extrude(h, divisões, torção, [topo, topo])`
levado ao mundo por essa base (com "dois lados", desce h antes). Girar: o contorno é deslocado para x ≥ 0 a partir do
ponto mais à esquerda e `revolve` (Y do 2D vira Z) é levado com colunas u, −n, v. Modo somar/tirar usa `add`/`subtract`
com a peça. Voxels: grade com amostras nos centros dos voxels (faces alinhadas caem exatamente na fronteira),
dentro/fora por cruzamentos em colunas Z (com um desvio pequeno para não acertar arestas) e paridade; borra
separável 3×3×3 *n* vezes; `Manifold.levelSet` com interpolação trilinear; limite de 8 milhões de voxels. A pintura
passa por `transferPaint` (cada triângulo novo pega a cor do triângulo pintado mais perto, `closestDist2` numa grade).
Fronteira de cor (`PaintEditor.smoothBoundary(r)`): pontos de fronteira nos vértices "mistos" (usados por cores
diferentes), amostrados a cada r/2 nas arestas entre dois mistos; os triângulos perto deles são subdivididos por
bisseção da aresta maior (`split2`) até arestas < r/3, e cada folha pega a cor de maior área num raio r (normais
parecidas, cos ≥ 0,7), lendo as cores antigas; no fim `coarsen()` reagrupa.

### Dividir por cor
Para cada filamento (menos o de maior área): cada triângulo pintado vira um prisma convexo (`hull`) que vai de
0,05 mm para fora até *profundidade* para dentro. A união dos prismas é intersectada com o modelo e subtraída das
cores já atribuídas. O corpo é o modelo menos todas as cores. A soma dos volumes é igual à do modelo (há teste).

## Arrastar peças e grade (`onPartDrag`, `snapDelta`)
No `pointerdown` sobre uma peça selecionada (sem outro modo ligado), a câmera para e o arraste usa o plano z = altura do
ponto clicado; a tela só desloca os grupos (`previewDrag`, somado à vista explodida) e, no fim, `main.js` aplica
`movePart` e `commit()`. A grade age no canto mínimo X/Y da seleção (`snapDelta`), em múltiplos do passo a partir do
centro da mesa (o mesmo das linhas desenhadas, `gridLines`).

## Ferramentas em blocos (`openTool`, `renderToolGrid`)
Os painéis de ferramenta têm `class="panel tool" data-panel="id" data-label="nome"` e começam com `hidden`. A grade
(`#tool-grid`) é montada em `main.js` na ordem `TOOL_ORDER`, com os ícones de `TOOL_ICONS` (SVG de traço, próprios).
`openTool(id)` abre/fecha cada painel clicando no `<h2>` dele (para os ouvintes que olham `data-open` rodarem) e
esconde os outros; fechar pelo título também esconde e desmarca o bloco. Painel novo de ferramenta: ponha
`class="panel tool"`, `data-panel`, `data-label` (nome curto do bloco), `hidden`, e um ícone em `TOOL_ICONS` e a posição em
`TOOL_ORDER`. Ordem da barra: Arquivo, Ferramentas, painéis de ferramenta (inclusive Filamentos e Exportar), Peças,
Impressora.

## Mesas da cena (`plateCenter`, `plateIndexAt`, `plateOf`)
As mesas ficam numa grade de `PLATE_COLS` = 2 colunas com `PLATE_GAP` = 20 mm: centro da mesa k em
(col·(largura+20), −linha·(profundidade+20)), col = k mod 2, linha = ⌊k/2⌋. Uma peça pertence à mesa onde está o centro
da sua caixa (`plateOf`; −1 fora da grade). `arrangeOnBed(..., firstPlate)` começa na mesa escolhida e continua nas
seguintes; `platesUsed` = maior mesa com peça + 1. Na vista, `setPlates(n, ativa)` redesenha n mesas (número em
textura de canvas, volume de impressão laranja na ativa); `framePlate`/`frameAllPlates` enquadram. As abas
(`renderPlates` em `main.js`, a cada `onChange`) mostram max(mesas usadas, `state.extraPlates`). `extraPlates` (mesas do "+"; o "×" diminui) fica no `state` e entra
no histórico de desfazer; a mesa ativa é só da vista e volta para "Todas" se deixar de existir.
Ao abrir um 3MF com `part.plate` (Bambu/Orca), `placeOnPlates` centraliza cada mesa do arquivo na mesa de mesmo número.

## Esboço numa face (`faceCamera`)
O clique dá ponto e normal (locais da peça); a câmera vai para ponto + normal · distância olhando para o ponto, e a curva
usa `dir = −normal` e `center = ponto`, então `rayPlane` põe os pontos no plano da face. No "tirar", a normal mandada ao
worker é `dir` (para dentro), e a extrusão vira um bolsão; nos outros modos é `−dir` (para fora).

## Animação do corte (`Viewer.animateApart`)
`anim = { start, ms, offsets }`; enquanto existe, o laço de desenho chama `applyExplode`, que soma a cada grupo
`offset · sin(π·t)` (t de 0 a 1) por cima da vista explodida e do arraste; em t ≥ 1 a animação some. As direções vêm de
`splitDirections` (lado do plano pelo centro da peça, ou direção centro − centro da original no corte por curva).

## Pinos atravessados (`pinsCrossed`)
`splitPlane` devolve `sites` (centro no plano, eixo, raio do furo, meio comprimento). `toPart` leva os novos para o lugar
de montagem da peça-base (`rigidFit(atual, home)`), soma aos `pins` herdados e guarda só os que encostam na caixa da
peça nova. Para conferir um plano, `rigidFit(home, atual)` traz os pinos para a posição atual; um pino cruza se o
alcance do cilindro na direção da normal do plano (|cos|·meio comprimento + |sen|·raio) passa dos dois lados.

## App instalável e offline (`sw.js`, `manifest.webmanifest`)
O service worker fica na raiz (escopo = o app inteiro, inclusive `tests/`). Na instalação guarda `APP` (página, CSS,
módulos de `src/`, ícones) e `CDN` (bibliotecas com versão fixa); depois, cada GET bem-sucedido entra no cache.
Mesma origem: rede primeiro e cache sem rede (com `ignoreSearch`, por causa de `?r=`); `cdn.jsdelivr.net`: cache
primeiro. O nome do cache (`parte3d-v1`) troca quando a estratégia mudar; caches antigos são apagados no `activate`.
Um teste confere que todo módulo de `src/` carregado pela página está em `APP` e que os arquivos existem.

## Grupos (`src/state.js`)
`part.group` é um número (ou null). `pickWithGroup` troca o clique numa peça pelo grupo inteiro; `groupParts` copia as
peças com o grupo novo (maior número em uso + 1) ou sem grupo, mantendo o id (a tela não remonta a malha).

## Números das peças na tela (`Viewer.updateLabels`)
Cada peça tem um `<span class="part-label">` numa camada HTML por cima do canvas. O ponto de apoio é o topo da peça
(centro em X/Y, Z máximo), somado ao deslocamento da vista explodida e projetado com a câmera a cada quadro; fora da
tela ou atrás da câmera, a etiqueta some. O texto é a posição na lista (`setParts`), igual ao número da lista.

## Testes
`tests/index.html` roda no navegador (pelo servidor local). Cobre a decodificação da pintura (ida e volta),
a leitura de 3MF (Bambu com componentes, modificadores, basematerials, unidades), as operações do worker e a
exportação 3MF/STL.
`tools/run-tests.mjs` abre essa página num Chrome sem janela (`--headless=new`, WebGL por SwiftShader) e lê
`window.__results` pelo protocolo de depuração, com o `WebSocket` do Node (22+), sem dependências. O workflow
`.github/workflows/testes.yml` sobe `python3 -m http.server` e roda o script a cada push na `main` e em pull requests.

## Pintura no app (`src/geo/painttools.js`)
O `PaintEditor` edita a camada `paint` em arrays que crescem, sem refazer a peça a cada movimento do mouse:
- **Pincel em esfera:** pinta os triângulos cujo centro cai na esfera. Os que cruzam a borda são divididos em 4
  (pontos médios) até a maior aresta ficar menor que 20% do raio. No fim da pincelada, `coarsen()` desfaz as
  divisões cujos 4 filhos ficaram da mesma cor: só a borda do traço fica fina (menos prismas no dividir por cor).
- **Preencher por ângulo:** espalha pelos vizinhos (vértice compartilhado) enquanto o ângulo entre faces vizinhas
  for menor que o limite.
- **Faixa de altura:** corta os triângulos exatamente nos planos Z1 e Z2 e pinta o que ficou entre eles.
- **Na tela:** a pele usa o próprio array do editor como posições; só os triângulos mudados (`takeDirty()`) são
  recalculados e enviados à placa de vídeo. No fim da pincelada, a peça nova "adota" o que já está desenhado
  (`viewer.adoptEntry`) e o editor continua valendo para a próxima pincelada na mesma peça.

### Depois de dividir (`layoutSplit` em `src/main.js`)
Cada peça nova passa pela operação `layflat` do worker (maior face do fecho convexo) e por
`applyAroundCenter(alignDownMatrix(normal))`. Depois `arrangeByFilament` (`src/geo/transform.js`) chama
`arrangeOnBed` uma vez por filamento, a partir da mesa `platesUsed(outras peças)`, para não cair em cima do que
já está na cena. A mesa k tem centro `plateCenter(k)` (veja "Mesas da cena"). Na região clicada, o resto fica no lugar e as
regiões separadas antes são reorganizadas junto com a nova (dividem a mesa da cor). "Dividir no lugar" pula tudo.

### Encaixe entre peças de cor (`shellSplit` no worker)
Pinos em mancha curva (`curvedPins`, quando `colorPins` acha a mancha não plana): candidatos = centros dos triângulos da
mancha, do mais perto do centro de área para fora; normal local = média por área dos triângulos a menos de
(raio do furo + parede); recusa se algum deles passa de 20° dela. A "flecha" (quanto os vértices próximos descem abaixo do
plano tangente) aprofunda o início do furo e do pino. As peças passam por `dropSlivers` (tira componentes de volume ~0).
Área de contato (`contactCore`): o que a cor toma do corpo passa a ser casca justa ∪ (casca alargada − miolo). O miolo é
um cilindro ao longo da normal média da mancha, centrado no ponto da mancha mais perto do centro de área; o raio sai de
~4 000 amostras espalhadas nos triângulos (grade baricêntrica), ordenadas pela distância no plano, até somar a fração
pedida; a altura cobre a mancha toda mais a profundidade e a folga.
Cada peça de cor = modelo ∩ prismas da cor − o que as cores anteriores tomaram. Com folga `g`, o que cada cor
"toma" do corpo e das cores seguintes são prismas **alargados**: cada aresta do triângulo sai `g` mm para fora no
plano dele e o fundo desce `g` mm a mais. Sobra um vão uniforme dos lados e no fundo. Os pinos (`colorPins`) só
entram em manchas planas: saem do fundo da peça de cor, atravessam o vão e entram num furo do corpo.

## Juntar peças num modelo pintado (`union` no worker + `unionPaint` em `src/geo/mesh.js`)
Cada peça entra com `asOriginal()`; na malha da união, `runIndex`/`runOriginalID` dizem de qual peça veio cada
triângulo. Peça sem pintura: o triângulo leva o filamento dela. Peça pintada: ficam os triângulos da pintura dela
cujo centro cai sobre um triângulo da união vindo dela. Depois da união, pedaços de volume zero (folhas que sobram
onde faces de peças diferentes coincidiam) são descartados. A cor de maior área vira o filamento da peça.

## Exportar 3MF do Bambu/Orca (`buildBambu3MF` em `src/io/export.js`)
- Uma peça = um objeto: malha em `3D/Objects/object_N.model` (centrada em X/Y, Z mínimo 0), componente no
  `3D/3dmodel.model`, item com a translação. `Application` = `BambuStudio-…`: sem isso o Bambu/Orca ignora as
  configurações do projeto.
- `Metadata/model_settings.config`: nome e `extruder` por objeto e parte; `<plate>` com os `model_instance`.
- `Metadata/project_settings.config`: só `filament_colour`, `filament_type` e `printable_area`/`printable_height`
  (sem o tamanho da mesa o Orca usa 200 mm e empurra as peças).
- Mesas: se todas as peças estão dentro das mesas da cena (grade de `plateCenter`, pelo centro da caixa), cada mesa
  da cena vira uma mesa do projeto, na mesma posição; senão `layoutOnBeds` distribui de novo na área útil.
  No Bambu/Orca a mesa i fica numa grade de ceil(√n) colunas, origem (col·1,2·largura, −linha·1,2·profundidade).
- Pintura (`painttree.js`): para cada triângulo da malha, os triângulos pintados no mesmo plano que se sobrepõem
  a ele (grade uniforme + eixos separadores em 2D). Uma cor só = folha; senão divide em 4 e repete. Atalho:
  se nenhum pintado por perto tem cor diferente da peça, o triângulo fica sem `paint_color`.
- Conferido no OrcaSlicer 2.4 pela linha de comando (`orca-slicer.exe --outputdir <pasta> --export-3mf saida.3mf
  entrada.3mf`): pintura, cores e mesas voltam iguais. A linha de comando centraliza o conteúdo de cada mesa
  (a interface não faz isso).
