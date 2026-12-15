# Roadmap

Legenda: ✅ feito · 🔜 próximo · 💡 ideia · ➖ não vamos fazer

Objetivo atual: ter **tudo o que o split3mf.com (hoje "Rivlo3D") oferece**, sem assinatura, rodando na VPS da empresa.
O levantamento das funções dele foi feito em 2026-12-14 a partir das páginas públicas do site.

## Comparação com o split3mf.com

| Função do split3mf | Parte3D | Fase |
|---|---|---|
| Abrir STL, 3MF, OBJ; exportar 3MF (com cores) e STL | ✅ | v0.1 |
| Leitura da pintura do Bambu/Orca/Prusa | ✅ | v0.1 |
| Perfis de impressora (96 no site) e tamanho personalizado | ✅ 26 perfis + personalizado | v0.1 |
| Margem da borda da mesa | ✅ | v0.1 |
| Ajustar à impressora (dividir para caber) | ✅ | v0.1 |
| Corte manual por plano com inclinação | ✅ | v0.1 |
| Conectores: cilindro, prisma triangular, prisma retangular | ✅ | v0.3 |
| Conector de pirâmide dupla do "ajustar à impressora" | ✅ pirâmide (fixa) | v0.3 |
| Folga do conector com guia justo/padrão/folgado | ✅ | v0.3 |
| Peça de teste de folga (de/até/passo) | ✅ | v0.3 |
| 1 conector a cada N cm², até 9 por face | ✅ | v0.3 |
| Numerar as duas faces do corte (gravado) | ✅ número da junta | v0.3 |
| Tamanho: escala %, medidas em mm, proporção travada | ✅ | v0.3 |
| Girar 90° | ✅ | v0.3 |
| Deitar na melhor face | ✅ | v0.3 |
| Encher a mesa com cópias; distribuir com espaço entre peças | ✅ | v0.3 |
| Várias mesas, organizar para usar menos mesas | ✅ organizar (gira peças compridas) | v0.3 |
| Verificar malha: furos, arestas não-manifold, faces invertidas, área zero, pedaços soltos; mostrar bordas abertas | ✅ | v0.3 |
| Reparo automático | ✅ | v0.2 |
| Remover pedaços soltos pequenos | ✅ | v0.3 |
| Simplificar (% de triângulos) | ✅ | v0.3 |
| Dividir por cor (automático, todas as cores) | ✅ | v0.1 |
| Dividir por cor clicando na região (e tecla Espaço) | ✅ | v0.4 |
| Métodos de fechamento do corte por cor (patch, película, CDT...) | ✅ peças para montar (v0.8.0: embutidos e blocos com divisas lisas) e casca | B |
| Encaixe entre peças de cor (área %, profundidade, folga) | ✅ profundidade, folga (vão uniforme) e área de contato sem folga (%) | v0.4 / v0.6 |
| Conectores automáticos entre peças de cor | ✅ em manchas planas (pino fixo na peça de cor, furo no corpo) | v0.4 |
| "Dividir no lugar" e deitar cada peça na melhor face após dividir | ✅ (e uma mesa por cor) | v0.4 |
| Pintura: pincel (tamanho mm), ângulo de borda, preencher área, faixa de altura | ✅ | v0.4 |
| Paleta de cores, adicionar cores | ✅ filamentos editáveis | v0.1 |
| Exportar 3MF no formato Bambu com pintura e configurações do projeto | ✅ (pintura, filamentos, cores, mesas e tamanho da mesa) | v0.4 |
| Converter peças separadas de um 3MF em um modelo único | ✅ (botão "Juntar peças num modelo pintado"; "Unir" também guarda as cores) | v0.4 |
| Organizar nas mesas por cor; número da peça visível | ✅ mesas por cor; número da peça na tela (lista e 3D) | v0.4 / v0.6 |
| Montar peças: juntar faces de corte automaticamente ou à mão; soldar em um modelo multicor | ✅ montar de volta, encostar faces clicando, soldar | v0.5 |
| Conector "onde eu clicar" na face, tamanho pela roda do mouse | ✅ (clica na seção antes de cortar) | v0.5 |
| Mover os planos de corte com alças na tela; animação do corte | ✅ alças (mover e inclinar) e animação do corte | v0.5 |
| Corte por curva desenhada / por esboço | ✅ curva desenhada (aberta ou fechada, na direção do olhar) e esboço | v0.5 |
| Bordas: arredondar / chanfrar (mm) | ✅ todas as bordas externas, até 20 mil triângulos (Minkowski) | v0.5 |
| Texto 3D (alto ou baixo relevo, altura e profundidade) | ✅ clicando na peça; também como peça separada | v0.5 |
| Formas: adicionar sólido ou furo | ✅ cubo, cilindro, cone, esfera | v0.5 |
| Esboço: extrudar / girar regiões, torção, tamanho do topo | ✅ plano de frente para a câmera ou numa face clicada | v0.5 |
| Reconstruir malha por voxels (densidade, tamanho do voxel) | ✅ tamanho do voxel e suavização, mantém as cores | v0.5 |
| Suavizar fronteira entre cores | ✅ raio em mm (voto da maioria) | v0.5 |
| Grade de encaixe (snap) 1 a 10 mm | ✅ arrastar peças na mesa e seta do corte | v0.6 |
| Grupos de peças | ✅ agrupar/desagrupar, seleção e movimento juntos | v0.6 |
| Contas, plano pago, anúncios, 30 idiomas | ➖ (uso interno, português) | — |

## Fases

### v0.3 ✅ Fase A: oficina (feita em 2026-12-14)
Formatos de conector, ajuste justo/padrão/folgado, peça de teste de folga, pinos por área, número da junta gravado,
tamanho/giro/deitar/cópias/organizar, diagnóstico de malha, remover pedaços, simplificar.

### v0.4 ✅ Fase B: cores (feita em 2026-12-14)
1. ✅ Pincel de pintura (esfera com tamanho em mm), preenchimento por ângulo de borda e faixa de altura, apagar.
2. ✅ Dividir por cor clicando na região.
3. ✅ Encaixe entre peças de cor (área %, profundidade, folga) e pinos automáticos entre elas (também em manchas curvas).
4. ✅ Depois de dividir: deitar cada peça na melhor face e organizar nas mesas por cor.
5. ✅ Exportar 3MF no formato do Bambu Studio/Orca (pintura preservada, filamentos e mesas configurados).
6. ✅ Converter um 3MF de peças separadas em um modelo único pintado (o caminho inverso).

### v0.5 ✅ Fase C: edição (feita em 2026-12-14)
1. ✅ Planos de corte arrastáveis na tela e conector "onde eu clicar".
2. ✅ Corte por curva desenhada.
3. ✅ Texto 3D, formas (sólido/furo), arredondar/chanfrar bordas.
4. ✅ Montar peças (juntar faces de corte) e soldar em um modelo multicor.
5. ✅ Esboço com extrudar/girar; reconstrução por voxels; suavizar fronteira de cor.

### v0.6 ✅ Acabamento das fases B e C (feita em 2026-12-14)
1. ✅ Número da peça na tela; área de contato sem folga no encaixe; pinos em manchas curvas.
2. ✅ Arrastar peças com grade de encaixe; grupos de peças; animação do corte; esboço numa face escolhida.

### v0.7 ✅ Infraestrutura e visual (feita em 2026-12-14)
1. ✅ Testes no GitHub Actions; volume e peso; aviso de pino atravessado; app instalável e offline.
2. ✅ Mesas em grade numeradas com abas; ferramentas em blocos com ícone; barra lateral mais curta.

### Visual ✅
- ✅ Todas as mesas na vista, numeradas, em grade; abas de mesa (Todas, Mesa N, +).
- ✅ Menu de ferramentas em grade de ícones, um painel de cada vez.

### Infraestrutura ✅
- ✅ Rodar os testes automaticamente no GitHub (Actions com navegador headless) a cada push.
- ✅ Versão instalável (PWA) para funcionar offline.
- ✅ Mostrar o volume e o peso estimado (g) de cada peça.
- ✅ Aviso quando um pino de corte anterior é atravessado por um corte novo.
