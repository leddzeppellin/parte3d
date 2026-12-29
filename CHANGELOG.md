# Changelog

Formato: [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/). Versões: [SemVer](https://semver.org/lang/pt-BR/).

## [Não lançado]

## [0.23.3] - 2026-12-29
### Corrigido
- Corte por contorno em parede reta e curva (poste, cilindro, pino): com o traço feito rápido, sobrava uma película fina em volta do recorte, e a cauda de andorinha dizia que não tinha por onde deslizar. O contorno agora volta para a superfície onde afundava na peça.

## [0.23.2] - 2026-12-29
### Mudado
- Prévia do corte por contorno mais rápida com cauda de andorinha. No elmo do Loki, a primeira cai de 3,6 para 2,6 s. Mudar a largura, o tipo de encaixe ou a tampa no mesmo traço aproveita as contas já feitas: de 3,5 para 0,7 s na largura. O corte sai igual.

## [0.23.1] - 2026-12-29
### Mudado
- Dividir cor (Peças para montar) e o corte do Propor partes mais rápidos, principalmente com muitas partes: no elmo do Loki, 8 partes caíram de 43 s para 18 s; 3 partes, de 5,8 para 4,4 s. As peças saem iguais.

## [0.23.0] - 2026-12-29
### Adicionado
- Ajustar à impressora: "Ver e editar os encaixes" mostra os pinos antes de cortar. Cada divisa entre dois blocos abre no mesmo editor do Corte e do Dividir cor: arrastar, mudar tipo, formato e medidas só daquele pino, pôr, tirar e ver os blocos separados.
### Corrigido
- Peça cortada em mais de um sentido (ex.: na largura e na altura): um pino podia ficar no caminho do corte seguinte e sair partido entre os blocos. Agora cada par de blocos vizinhos tem os próprios pinos, longe dos outros cortes.
### Mudado
- No Ajustar, o número da junta agora é um por par de blocos vizinhos. Antes, um corte que atravessava vários blocos levava um número só, gravado em apenas dois deles.
- Onde o pino não cabe metade para cada lado, o Ajustar tenta entrar menos no lado fino e mais no outro, como já fazia a prévia do Corte.

## [0.22.0] - 2026-12-28
### Adicionado
- Dividir cor: "Ver e editar os encaixes" mostra os pinos antes de dividir. Cada divisa (onde duas peças se encostam) abre no mesmo editor do Corte e do Contorno: arrastar o pino, mudar tipo, formato e medidas só dele, pôr, tirar, inverter macho e fêmea, ver as peças separadas. Vale também para a região clicada e para o Propor partes.
- A conferência avisa quando um pino bate no pino de outra divisa ou passa para a outra peça numa divisa curva.
### Mudado
- No Dividir cor, os pinos automáticos agora respeitam o tipo "Pressão" e o estilo (chanfrado, cônico) escolhidos no painel Pinos; antes saíam sempre retos.

## [0.21.2] - 2026-12-28
### Mudado
- Prévia do corte por contorno muito mais rápida em modelo grande: no elmo do Loki, de cerca de 25 s para 3 s. A tampa plana e a cauda de andorinha também ficaram mais rápidas. O corte é o mesmo; o pino automático pode nascer em outro lugar igualmente bom da face.

## [0.21.1] - 2026-12-27
### Corrigido
- 3MF exportado com peça quase do tamanho da mesa (ex.: 200 mm na AD5X de 220) dava "caminho do G-code ultrapassa os limites da placa": o fatiador punha uma saia (skirt) em volta, fora da mesa. O 3MF agora vai sem saia, como nos perfis da Flashforge e da Bambu Lab.

## [0.21.0] - 2026-12-27
### Adicionado
- Relatório da importação no painel Arquivo: por peça, faces, buracos, arestas com 3 ou mais faces, faces ao contrário, se é fechada e o que o app consertou ao abrir. Peça com defeito nunca entra calada: aviso na vista 3D e botões "Fechar malha" e "Ver os buracos".
- Aviso quando um buraco grande ganha uma tampa reta. Tempo de abertura na barra de status.
- Cena guardada no próprio navegador: fechou ou recarregou a página, as peças voltam. Dá para desligar no painel Arquivo.
- "Cena anterior": Substituir e Resetar guardam uma cópia da cena que saiu, e "Voltar à anterior" troca as duas.
- "Resetar tudo": só a cena, ou a cena e todas as opções. Pergunta antes.
### Mudado
- "Fechar malha" (antes "Reparar", ⚕) só troca a peça se ela ficou mesmo fechada; se não, diz o que sobrou e não muda nada. "Verificar malha" usa o mesmo relatório.
### Corrigido
- Peça do avesso ou com algumas faces viradas é acertada ao abrir (os cortes saíam ao contrário).

## [0.20.0] - 2026-12-27
### Adicionado
- Encaixes editados um a um antes de cortar, no corte por contorno e no corte por plano ("Ver e editar os encaixes"): arraste o pino na face do corte, gire, mude tipo, formato, largura, comprimento, quanto entra em cada peça e folga só daquele pino, inverta macho e fêmea, ponha e tire pinos. "Usar em todos" copia as medidas.
- Aviso enquanto arrasta: laranja com parede fina, vermelho se fura a parede, passa da face do corte ou encosta em outro pino, com quanto cabe ali e o botão "Encurtar para caber aqui".
- "Ver as peças separadas": afasta as duas partes na tela para ver a face e os pinos, sem cortar nada.
- Formato D e pino retangular. Tempo da prévia e do corte na barra de status.
### Mudado
- No corte por plano, "Ver e editar os encaixes" substitui "Pôr com o mouse". Com a prévia aberta, Ctrl+Z e Delete mexem só nos pinos.
### Corrigido
- Peça com a borda do corte cheia de vértices ganhava pinos demais no automático (8 em vez de 1 no chifre do elmo).

## [0.19.0] - 2026-12-27
### Adicionado
- Deitar na melhor face mostra o critério: área que encosta na mesa, altura final e área que pede suporte. Com uma peça selecionada, o painel Tamanho lista as outras faces para trocar com um clique. Peça côncava ou com ponta (pouco contato com a mesa) ganha aviso de pouco apoio. "Deitar na face clicada" também mostra essas medidas.
- Tamanho real: escalar pela altura ou pelo maior lado, digitando a medida em mm, com antes/depois (X × Y × Z) e aviso se passar da mesa.
- Aviso de peça maior que a mesa ao escalar, deitar e organizar, dizendo se cabe virando de lado ou na diagonal ou se não cabe em posição nenhuma.
### Mudado
- A melhor face agora é a com mais contato real com a mesa e menos suporte (antes era só a maior face da casca). Também vale ao deitar as peças depois de dividir.
- Organizar usa a margem da borda da impressora, separada do espaço entre peças.
### Corrigido
- 3MF exportado abria no Flash Studio (Orca-Flashforge) com erro pedindo para zerar a extrusora (G92 E0) antes de cada camada.

## [0.18.0] - 2026-12-22
### Adicionado
- Corte por contorno: "Seguir o sulco, até N mm" (ligado por padrão). Ao fechar o traço, ele é puxado para o vinco mais perto, sem se afastar mais que essa distância; a prévia mostra o traço novo em verde e o seu apagado, com quanto dele caiu no sulco e o tempo. Sem sulco perto, fica o seu traço, com aviso. Mudar a distância com a prévia aberta procura de novo.

## [0.17.0] - 2026-12-21
### Adicionado
- Propor partes (no painel Dividir cor, para modelo de uma cor só): acha os sulcos do modelo e pinta cada parte de uma cor para conferir, sem cortar nada. Contador com − e +, escolher partes clicando (na tela ou na lista), Juntar escolhidas, Subdividir e Travar. "Cortar nas partes" usa o motor do Dividir cor (pinos, mesas e exportação), com todas as partes como bloco inteiro, e as peças voltam ao filamento da peça original. O tempo da análise aparece no painel.

## [0.16.0] - 2026-12-19
### Adicionado
- Conectores como no Orca, num quadro só que aparece no Corte, no Ajustar e no Pinos: tipo (Nenhum, Preso, Solto, Pressão), formato (círculo, quadrado, hexágono, triângulo), estilo (reto, cônico, chanfrado), tamanho, profundidade e folga.
- Pino de pressão: preso numa peça, com fenda e ressalto; entra apertando e trava no sulco do furo.
- "Pôr com o mouse" no Corte: clique na seção põe o conector, arrastar move, botão direito tira, roda do mouse muda o tamanho; o marcador mostra o formato escolhido.
- Corte por contorno: pino solto, preso ou de pressão, com formato e estilo.

## [0.15.0] - 2026-12-19
### Adicionado
- Barra na tela para mexer nas peças, como nos fatiadores: Mover (M), Girar (R) com três anéis (passo de 1°, Shift 15°, Alt livre), Deitar na face clicada (D) e Organizar (A).
- Painel Tamanho e posição: giro fino por eixo (±1°, ±5°, ±15° ou ângulo digitado), posição X/Y na mesa e escolha da mesa (ou uma nova).
- Arrastar a peça e soltar na aba de uma mesa manda a peça para lá; setas do teclado empurram 1 mm (Shift 10 mm).

## [0.14.0] - 2026-12-18
### Adicionado
- Corte por contorno: formatos de pino Cilindro, Cavilha (pontas chanfradas e saída de ar e cola), Quadrado, Hexagonal e Triangular. Cavilha e hexagonal também no corte por plano.
### Corrigido
- Corte por contorno com um lado fino (a parede do colar do Loki, uma placa fina): antes nenhum pino cabia e o corte saía sem encaixe, com o aviso só na barra de status. Agora o pino entra pouco no lado fino e mais no outro, e o aviso fica no painel.

## [0.13.1] - 2026-12-18
### Corrigido
- Corte por contorno numa base abaulada (o chifre do Loki sobre a placa curva): a tampa curva afundava na placa e o resto ficava com um "bolso" embaixo do colar. Agora a tampa continua a superfície que está em volta do traço.

## [0.13.0] - 2026-12-18
### Alterado
- Corte por contorno: a tampa do corte agora segue a curva desenhada, em vez de um plano. Na base curva de um chifre, a base sai limpa, sem a "saia" aparada, sem lasca solta, e as duas peças casam.
- As opções de encaixe do contorno ficam no painel dele (não mexem mais no "Criar pinos" do Dividir cor).
### Adicionado
- Tampa plana como opção ("Plana, para apoiar na mesa"): antes de cortar, a prévia mostra em vermelho o que o plano vai aparar.
- Encaixe no corte por contorno: nenhum, pinos (quantos, diâmetro e altura; nascem perpendiculares à tampa, também na curva) ou cauda de andorinha (largura, profundidade e ângulo; o recorte entra deslizando e não sai puxando). A prévia mostra onde nascem; se não couber, o app avisa e diz o que cabe.
- Ponto branco no fim do traço e aviso quando um trecho recomeça longe dele.
### Corrigido
- "Fechar e cortar" liga também quando o traço passa um pouco do ponto inicial.

## [0.12.1] - 2026-12-18
### Corrigido
- Corte por contorno: ao passar o mouse pela borda da peça (por exemplo, a lateral de um chifre), o traço não salta mais para a parte de trás do modelo; antes o recorte podia sair em pedaços soltos.

## [0.12.0] - 2026-12-17
### Adicionado
- Corte por contorno: trace uma linha sobre a peça, em volta da parte que quer separar, girando a vista no meio (arraste fora da peça, botão direito ou Espaço); perto do começo o ponto inicial acende e soltar fecha e corta. O corte atravessa a parede inteira, também em peça oca, e a tampa sai plana para apoiar na mesa. Pinos de encaixe opcionais, com folga ajustável (padrão 0,15 mm). Esc cancela; Desfazer tira o último trecho ou o corte.
- Botão "Cancelar" durante o corte por contorno: nada muda na cena.
### Alterado
- Levar a pintura para peças novas ficou mais rápido em modelos com milhões de triângulos.

## [0.11.0] - 2026-12-17
### Adicionado
- Barra de botões na vista 3D para escolher a região a separar ("Separar região", "Sair") e para desenhar a curva ("Terminar", "Apagar ponto", "Cancelar"): funciona no celular, sem teclado.
### Corrigido
- No celular, abrir uma ferramenta leva a tela até o painel dela, sem esconder a barra de cima.
- Enquanto o app processa, o painel não aceita toques (não dá mais para dividir duas vezes sem querer).
- Botões, caixas de marcar e ícones da lista com tamanho de dedo (44 px) em telas de toque; a barra de cima cabe em celulares de 360 px.

## [0.10.0] - 2026-12-17
### Adicionado
- Botão Exemplo com peças na cena pergunta antes: substituir, adicionar à cena ou cancelar (cancelar mantém a divisão).
- Opção "Criar pinos de encaixe" antes de dividir por cor, lembrada neste navegador. Desmarcada, divide só as peças por cor, sem pinos nem furos.
- Painel Filamentos explica as cores e permite escolher o filamento da peça selecionada.
- Durante operações longas, o aguarde mostra o tempo e, se passar de 90 s, sugere que pode ter faltado memória.
- Identidade CapiMaker: fundo Pantanal, verde-água nos destaques, laranja na ação principal, fontes Baloo 2 e Nunito, logo com o selo 3D e as três faixas, favicon e ícones novos.
- Boas-vindas com o mascote, as três faixas e o slogan "Sua ideia, camada por camada."; tela vazia com o mascote depois de excluir tudo.
- Ao abrir um arquivo com peças na cena, o app pergunta: substituir, adicionar ou cancelar.
- Arquivo grande (mais de 15 MB): o aviso vem antes, com "Abrir mesmo assim" ou "Cancelar".
- Legenda das cores dos filamentos na vista 3D, avisando quando a cor vem da paleta e não do arquivo; a lista mostra o filamento de cada peça.
- Imagem de prévia do link nova, com o mascote.
### Corrigido
- Adicionar um arquivo à cena não muda mais a cor das peças que já estavam.
- O aviso de cópias diz quantas entraram, quantas ficaram de fora e por quê.
- Aviso das cópias que não entraram também quando o Bambu lista as cópias só nas mesas (ex.: 6 cópias, 1 importada).
- A peça azul não aparece mais lilás quando selecionada.
- "Dividir peças selecionadas" fica desligado sem seleção, com dica; o erro antigo some ao selecionar.
### Alterado
- Mensagens com plural de verdade ("1 peça", "3 peças"), sem "peça(s)"; "divisa" virou "junção".
- Nomes de peça legíveis na lista ("Boneco de neve — cor 3", "Argola"); o nome no arquivo exportado não muda.
- O contador mostra o total de itens: "4 itens selecionados (3 peças + 1 pino)"; os pinos do Dividir cor já entram na seleção.
- Todos os botões desligados com o mesmo cinza apagado.

## [0.9.0] - 2026-12-17
### Corrigido
- Abrir um arquivo nunca mais falha em silêncio nem apaga a cena aberta: se a leitura ou a conferência das peças falhar (inclusive por falta de memória), a cena anterior continua como estava e aparece um aviso com a causa provável e o que tentar.
- Depois de uma falta de memória no processamento, a próxima operação funciona sem recarregar a página.
### Adicionado
- Aviso de memória (sem bloquear) ao abrir arquivo grande (mais de 15 MB) ou com muita pintura.
- Aviso quando a placa do 3MF tinha várias cópias de um objeto e nem todas foram importadas; o status lista as cópias importadas.
- Boas-vindas na tela vazia: o que o Parte3D faz em uma frase, botão para ver com o exemplo e o selo "Seu arquivo não sai do seu computador" (também ao lado do botão de abrir).
- Caminho principal no alto da barra: 1 Abrir → 2 Impressora → 3 Dividir cor → 4 Exportar; cada passo abre o painel certo.
- Prévia bonita ao compartilhar o link (WhatsApp, Instagram etc.): título, descrição e imagem.
- Celular e janela estreita: a vista 3D fica em cima com altura mínima e o painel embaixo; o botão "Só 3D" esconde o painel para a vista ocupar a tela toda. Os textos quebram linha em vez de ficarem cortados.
- O painel Exportar diz o que vai no arquivo (peças e pinos).
### Alterado
- Baixar 3MF, Baixar STLs, Selecionar todas e Excluir ficam desligados quando não há peça (Excluir também sem seleção), com o motivo na dica.
- "Só as peças selecionadas" leva junto os pinos das peças escolhidas e avisa; a lista de peças mostra quando um pino delas ficou fora da seleção.
- Desfazer e Refazer atualizam a mensagem da barra de status.
- Dividir cor e Exportar vêm primeiro na grade de ferramentas; Texto, Esboço e Reparar ficam no bloco "Mais". O painel Impressora fica logo abaixo do Arquivo.

## [0.8.2] - 2026-12-16
### Corrigido
- 3MF exportado para Bambu/Orca com mais de uma peça abria no Bambu Studio com as malhas trocadas entre as peças (peças no lugar errado ou fora da mesa).
- O nome sugerido ao exportar passa a ser o do arquivo aberto (antes vinha o nome da primeira peça, como "Mesa 1 · ...").
### Mudado
- O 3MF para Bambu/Orca leva o nome da impressora e do material nos perfis e a densidade do filamento: o Bambu Studio mostra o peso no fatiamento e o aviso de "predefinição personalizada" lista "Parte3D" em vez de vir vazio.

## [0.8.1] - 2026-12-16
### Corrigido
- 3MF salvo no Flash Studio (Orca-Flashforge) com texto gravado: abre com os nomes, filamentos e mesas certos (antes vinha tudo com nome genérico, no filamento 1 e sem as mesas do arquivo).
### Adicionado
- Peças negativas do slicer (texto gravado, furos) são recortadas da peça ao abrir o 3MF, em vez de virarem peças soltas.

## [0.8.0] - 2026-12-15
### Adicionado
- "Dividir por cor" refeito para produção (método "Peças para montar", agora o padrão): cada mancha vira uma peça que dá para imprimir e encaixar. Mancha que olha para um lado só vira um embutido; mancha que dá a volta no modelo vira um bloco inteiro. As divisas são lisas e, quando o contorno permite, planas.
- Pinos entre os blocos, conferidos nas duas peças; se o pino escolhido não couber, o app tenta um mais fino (até 2,5 mm).
- Avisos de peças pequenas demais para imprimir e de encaixes que podem travar; opção "Ignorar manchas menores que (mm²)".
### Mudado
- Folga do encaixe passa a vir em 0,15 mm e os pinos vêm ligados. O método antigo continua em "Casca fina".
### Corrigido
- Dividir por cor em modelos muito pintados (centenas de milhares de triângulos) agora termina; antes ficava preso na primeira cor.

## [0.7.3] - 2026-12-15
### Corrigido
- Abrir um 3MF com muita pintura (centenas de milhares de triângulos pintados) não dá mais o erro "Maximum call stack size exceeded".

## [0.7.2] - 2026-12-15
### Adicionado
- Criar uma mesa com "+" ou remover com "×" agora pode ser desfeito e refeito (Ctrl+Z / Ctrl+Y).

## [0.7.1] - 2026-12-14
### Corrigido
- "Ajustar à impressora" com o número da junta gravado não trava mais (erro "Aborted()") em modelos muito grandes, de milhões de triângulos.

## [0.7.0] - 2026-12-14
### Adicionado
- Barra lateral mais curta: Ferramentas logo abaixo de Arquivo, blocos menores (4 por linha), Filamentos e Exportar também viram blocos, e as opções menos usadas de Peças ficam em "Mais opções". Abas de mesa mais compactas, com o número da mesa em destaque, e número no chão da mesa maior.
- Ferramentas em blocos com ícone (Ajustar à impressora, Cortar, Pinos, Pintar, Dividir por cor, Tamanho e posição, Montar e soldar, Texto e formas, Esboço, Reparar e simplificar): um clique mostra só o painel daquela ferramenta. O painel Impressora começa recolhido, com a impressora escolhida no título.
- Mesas: todas aparecem na vista, numeradas, numa grade de 2 colunas; abas embaixo da vista ("Todas", "Mesa 1", "Mesa 2"..., "+") para ver uma mesa, escolher onde "Organizar" e as cópias vão, criar uma mesa vazia (duplo clique numa aba seleciona as peças daquela mesa). Projetos do Bambu/Orca com várias mesas abrem cada mesa no seu lugar.
- O app pode ser instalado (botão "Instalar" no topo, quando o navegador oferece) e abre sem internet depois da primeira visita.
- Corte manual: aviso em vermelho quando o plano atravessa pinos de um corte anterior (também depois de mover ou girar a peça).
- Peso de cada peça na lista (e volume ao passar o mouse), com o total das selecionadas; escolha do material (PLA, PETG, ABS, ASA, TPU, PC, Nylon) no painel Peças.

## [0.6.0] - 2026-12-14
### Adicionado
- Esboço numa face: com "Desenhar numa face", clique na peça e a vista fica de frente para a face; o contorno é desenhado nela, e "tirar" faz um bolsão para dentro.
- Animação do corte: depois de cortar (plano ou curva), as partes se afastam um pouco e voltam, mostrando a divisão (caixa "Animar o corte").
- Grupos de peças (botões "Agrupar" e "Desagrupar" no painel Peças): clicar numa peça do grupo seleciona todas, e elas se movem juntas.
- Arrastar uma peça selecionada move as selecionadas na mesa; "Grade de encaixe" (1, 2, 5 ou 10 mm, Alt solta) alinha a posição e também a seta do plano de corte.
- Dividir por cor: o pino entre a peça de cor e o corpo também vai em manchas curvas (onde a superfície é quase plana no tamanho do pino).
- Dividir por cor: "Área de contato sem folga (%)" deixa o meio de cada peça de cor encostado no corpo e a folga só nas bordas.
- Número de cada peça na tela 3D, o mesmo da lista (clique no número seleciona a peça; caixa "Números das peças na tela" no painel Peças).

### Corrigido
- Dividir por cor não deixa mais pedaços soltos de volume zero junto das peças.

## [0.5.0] - 2026-12-14
### Adicionado
- Painel "Esboço e reconstrução": desenhe um contorno e extrude (altura, torção, topo menor, para os dois lados) ou gire em torno de um eixo, como peça nova ou somando/tirando da peça selecionada; "Reconstruir por voxels" refaz a malha numa grade (fecha furos, junta pedaços, arredonda) mantendo as cores.
- Pintar: "Suavizar fronteira" tira dentes e manchinhas menores que o raio escolhido na fronteira entre as cores.
- Painel "Montar e soldar": montar de volta as peças cortadas ou divididas (mesmo depois de deitar e organizar), encostar duas faces clicando nelas e soldar as peças num modelo multicor.
- Painel "Texto, formas e bordas": texto 3D, cubo, cilindro, cone e esfera aplicados clicando na peça, em alto relevo, baixo relevo/furo ou como peça separada para outra cor; arredondar ou chanfrar as bordas externas (raio em mm).
- Corte por curva (painel Corte manual): desenhe na tela com cliques ou à mão livre e a peça é cortada pela curva na direção em que você está olhando. Curva aberta divide em dois lados (as pontas se prolongam em linha reta); curva fechada recorta o que está dentro.
- Corte manual: alças na tela para mover (seta laranja) e inclinar (bolinhas azul e verde) o plano, e "Escolher onde ficam os pinos": a seção do corte aparece em amarelo, clique põe ou tira um pino e a roda do mouse sobre ele muda a largura.

## [0.4.0] - 2026-12-14
### Adicionado
- Painel "Pintar": pincel em esfera (tamanho em mm, atalhos [ e ]), preencher por ângulo de borda, faixa de altura (Z de/até), apagar (volta para a cor do corpo). Cada pincelada pode ser desfeita.
- Dividir por cor: "Folga do encaixe (mm)" deixa um vão uniforme entre cada peça de cor e o corpo, e "Pino entre a peça de cor e o corpo" coloca pinos nas manchas planas (medidas do painel Conectores).
- "Escolher a região clicando" no painel Dividir por cor: clique numa mancha, ela fica contornada em vermelho e o Espaço separa só ela (o resto continua pintado).
- Depois de dividir por cor, cada peça é deitada na melhor face e vai para uma mesa da sua cor, à direita das peças que já estão na cena. A opção "Dividir no lugar" deixa tudo onde estava.
- Exportar 3MF no formato do Bambu Studio / OrcaSlicer (padrão): abre como projeto, com a pintura (inclusive a feita no app), o filamento de cada peça, as cores, uma mesa para cada mesa da cena e o tamanho da mesa. O "3MF padrão" continua disponível no seletor de formato.
- "Juntar peças num modelo pintado" (painel Dividir por cor): une peças separadas (por exemplo, um 3MF com uma peça por cor) num modelo só, com a cor de cada peça guardada como pintura. O botão "Unir" também passou a guardar as cores.
### Corrigido
- Exportar 3MF do Bambu/Orca: peças montadas (uma em cima da outra) não são mais baixadas uma a uma até a mesa.

## [0.3.0] - 2026-12-14
### Adicionado
- Painel "Tamanho e posição": medidas em mm ou escala %, girar 90°, deitar na melhor face, cópias, encher a mesa, organizar em mesas.
- Painel "Malha": relatório de defeitos com bordas abertas em vermelho, remover pedaços pequenos, simplificar.
- Formatos de conector: cilindro, prisma quadrado, prisma triangular e pirâmide (sempre fixa, sem suporte).
- Ajuste pronto do encaixe: justo (0,10), padrão (0,20) ou folgado (0,30 mm).
- Quantidade de pinos por área ("1 pino a cada N cm²", até 9 por face).
- Número da junta gravado em baixo relevo nas duas faces de cada corte (mesmo número = se encaixam).
- Peça de teste de folga: barra com um furo por folga, valor gravado ao lado, e um pino.

## [0.2.0] - 2026-12-14
### Adicionado
- Conserto automático de malha ao abrir (arestas com 1, 3 ou 4 triângulos e buracos).
- Nome da peça mostra a mesa de origem em projetos com várias mesas.
- Botão "Enquadrar" (tecla F) para centralizar a câmera na seleção.
- Aviso quando nenhum pino cabe numa seção de corte.
### Corrigido
- Leitura de 3MF grande cerca de 5 vezes mais rápida.
- Pinos conferidos em 3D: o furo não vaza mais pela lateral em superfícies curvas.
- Dividir por cor ignora manchas desprezíveis em vez de criar peça-lixo.
- Lista de filamentos vem das cores do arquivo (sem filamento extra).
- Peça pintada usa como cor principal a de maior área.

## [0.1.0] - 2026-12-14
### Adicionado
- Abrir STL, OBJ e 3MF (Bambu Studio, OrcaSlicer, Creality Print, Orca-Flashforge, PrusaSlicer, 3MF padrão), com leitura da pintura multicor.
- Perfis de impressora (Bambu Lab, Creality, Flashforge, Prusa e outras) e tamanho personalizado.
- Ajustar à impressora, corte manual com inclinação, conectores (pino solto ou fixo).
- Dividir por cor, unir peças, separar partes soltas, reparar malha.
- Vista explodida, desfazer/refazer, edição de cores dos filamentos.
- Exportar 3MF (peças distribuídas na mesa, com cores) e STLs em .zip.
- Página de testes automáticos (`tests/`).
