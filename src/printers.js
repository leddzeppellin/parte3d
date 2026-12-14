// Perfis de impressora: volume de impressão em mm (X, Y, Z).
// Os valores são os anunciados pelos fabricantes. Confira na sua máquina e
// ajuste nos campos da tela; a escolha fica salva no navegador.
export const PRINTERS = [
  { group: 'Bambu Lab', name: 'Bambu Lab A1 mini', bed: [180, 180, 180] },
  { group: 'Bambu Lab', name: 'Bambu Lab A1', bed: [256, 256, 256] },
  { group: 'Bambu Lab', name: 'Bambu Lab P1P / P1S', bed: [256, 256, 256] },
  { group: 'Bambu Lab', name: 'Bambu Lab X1 / X1C / X1E', bed: [256, 256, 256] },
  { group: 'Bambu Lab', name: 'Bambu Lab P2S', bed: [256, 256, 256] },
  { group: 'Bambu Lab', name: 'Bambu Lab H2D (um bico)', bed: [325, 320, 325] },

  { group: 'Creality', name: 'Creality Ender-3 V3 SE', bed: [220, 220, 250] },
  { group: 'Creality', name: 'Creality Ender-3 V3 KE', bed: [220, 220, 240] },
  { group: 'Creality', name: 'Creality Ender-3 V3', bed: [220, 220, 250] },
  { group: 'Creality', name: 'Creality Ender-3 V2 / Neo', bed: [220, 220, 250] },
  { group: 'Creality', name: 'Creality Ender-5 S1', bed: [220, 220, 280] },
  { group: 'Creality', name: 'Creality K1 / K1C', bed: [220, 220, 250] },
  { group: 'Creality', name: 'Creality K1 Max', bed: [300, 300, 300] },
  { group: 'Creality', name: 'Creality K2 Plus', bed: [350, 350, 350] },
  { group: 'Creality', name: 'Creality Hi', bed: [260, 260, 300] },

  { group: 'Flashforge', name: 'Flashforge Adventurer 5M / 5M Pro', bed: [220, 220, 220] },
  { group: 'Flashforge', name: 'Flashforge AD5X', bed: [220, 220, 220] },
  { group: 'Flashforge', name: 'Flashforge Adventurer 4', bed: [220, 200, 250] },
  { group: 'Flashforge', name: 'Flashforge Adventurer 3', bed: [150, 150, 150] },
  { group: 'Flashforge', name: 'Flashforge Creator 4', bed: [400, 350, 500] },

  { group: 'Prusa', name: 'Prusa MINI+', bed: [180, 180, 180] },
  { group: 'Prusa', name: 'Prusa MK4 / MK4S', bed: [250, 210, 220] },
  { group: 'Prusa', name: 'Prusa CORE One', bed: [250, 220, 270] },

  { group: 'Outras', name: 'Elegoo Neptune 4 / 4 Pro', bed: [225, 225, 265] },
  { group: 'Outras', name: 'Anycubic Kobra 3', bed: [250, 250, 260] },
  { group: 'Outras', name: 'Personalizada', bed: [220, 220, 250], custom: true },
];

const KEY = 'parte3d.printer';

export function loadPrinterChoice() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved && Array.isArray(saved.bed)) return saved;
  } catch { /* ignora */ }
  return { name: 'Bambu Lab A1', bed: [256, 256, 256], margin: 5 };
}

export function savePrinterChoice(choice) {
  localStorage.setItem(KEY, JSON.stringify(choice));
}
