# Roadmap

Legenda: ✅ feito · 🔜 próximo · 💡 ideia

## v0.1 ✅
- Abrir STL/OBJ/3MF com pintura dos slicers; perfis de impressora; ajustar à impressora; corte manual;
  conectores; dividir por cor; unir/separar; exportar 3MF e STL; desfazer; testes.

## v0.2 🔜 (robustez com arquivos reais)
- Testar com projetos reais do Bambu Studio, Creality Print e Orca-Flashforge; corrigir o que aparecer.
- Numerar as faces de corte com texto em baixo relevo (peça 1 ↔ peça 2).
- Aviso quando um pino de corte anterior é atravessado por um corte novo.
- Mostrar o volume e o peso estimado (g) de cada peça.

## v0.3 🔜 (cores)
- Pincel de pintura no app (para STL sem cor): pincel por esfera, preenchimento por ângulo de borda e faixa de altura.
- Encaixe entre peças de cor (folga configurável), para montar por encaixe em vez de colar.
- Exportar 3MF no formato Bambu/Orca: pintura preservada, uma mesa por cor, filamentos já configurados.

## v0.4 💡 (edição)
- Mover, girar e escalar peças; deitar na face (escolher a face que fica na mesa).
- Corte por esboço (linha desenhada sobre a peça) e corte em encaixe (rabo de andorinha).
- Simplificar malha (reduzir triângulos) e reparo avançado.
- Organizar a mesa automaticamente em várias mesas, no próprio app.

## Infraestrutura 💡
- Rodar os testes automaticamente no GitHub (Actions com navegador headless) a cada push.
- Versão instalável (PWA) para funcionar offline.
