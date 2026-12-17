# Como os slicers gravam cores no 3MF

Notas de referência para manter o leitor (`src/io/threemf.js` e `src/io/paint.js`).

## Estrutura do pacote
Um 3MF é um zip. Arquivos que importam:

| Arquivo | Quem grava | Conteúdo |
|---|---|---|
| `_rels/.rels` | todos | aponta o modelo principal (normalmente `3D/3dmodel.model`) |
| `3D/3dmodel.model` | todos | `<resources>` (objetos) e `<build>` (itens na mesa, com transformação) |
| `3D/Objects/object_N.model` | Bambu, Orca e forks | malhas das partes, referenciadas por `<component p:path=...>` |
| `Metadata/model_settings.config` | Bambu, Orca e forks | XML: por objeto e por parte, `extruder`, `name` e `subtype` |
| `Metadata/project_settings.config` | Bambu, Orca e forks | JSON: `filament_colour` = lista de cores `#RRGGBB` |
| `Metadata/Slic3r_PE_model.config` | PrusaSlicer | XML: volumes por faixa de triângulos (`firstid`, `lastid`) com `extruder` e `volume_type` |
| `Metadata/Slic3r_PE.config` | PrusaSlicer | texto: `; extruder_colour = ...` e `; filament_colour = ...` |

- Cópias no Bambu/Orca: cada `<plate>` do `model_settings.config` lista `model_instance` (`object_id`,
  `instance_id`). Um projeto pode ter várias instâncias de um objeto e um `<item>` só no `<build>` (boneco de neve do
  MakerWorld: 6 instâncias, 1 item). O Parte3D conta o maior dos dois e avisa as cópias que não importou.
- `subtype` diferente de `normal_part` (Bambu/Orca: `modifier_part`, `negative_part`, `support_blocker`,
  `support_enforcer`) **não é geometria** e é ignorado. No Prusa, `volume_type` diferente de `ModelPart` também.
- Transformação 3MF: 12 números `m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32`, para vetor-linha
  (`p' = p·M`, translação em `m30 m31 m32`). Componentes: `mundo = item · componente`.
- Unidade: atributo `unit` do `<model>` (milímetro por padrão; também micron, centímetro, polegada, pé, metro).
- 3MF padrão: cor por triângulo via `pid`/`p1` apontando para `<basematerials>` (`displaycolor`) ou
  `<colorgroup>` (`color`); o objeto pode ter `pid`/`pindex` padrão.

## Pintura por triângulo (TriangleSelector)
Atributo do `<triangle>`:
- Bambu Studio, OrcaSlicer, Creality Print, Orca-Flashforge: `paint_color="..."`
- PrusaSlicer: `slic3rpe:mmu_segmentation="..."`

O Flash Studio (Orca-Flashforge) grava o texto gravado como parte `subtype="negative_part"` com `<slic3rpe:shape>` e
`<slic3rpe:text>` no `model_settings.config`, **sem declarar** `xmlns:slic3rpe`: o leitor declara esses prefixos antes de
ler (`declarePrefixes`). Partes negativas são subtraídas das partes normais do mesmo objeto ao abrir.

O Creality Print 7.3 também grava `face_property="3"` em alguns triângulos (em peças de qualquer cor): não é
pintura e é ignorado. As cores dos filamentos vêm como `#RRGGBBAA`; a transparência é descartada.

O valor é uma string hexadecimal que codifica uma **árvore de subdivisão** do triângulo:

1. Leia os caracteres **do último para o primeiro**. Cada caractere é um nibble (4 bits) com o próprio valor hexadecimal.
2. Para cada nó, leia um nibble `code`:
   - `code & 0b11` = número de lados divididos (0 = folha; 1, 2 ou 3 = nó com 2, 3 ou 4 filhos).
   - **Folha:** `code >> 2` é o estado (0..2). Se for 3 (`0b11`), leia mais um nibble `n`:
     se `n != 0b1110`, estado = `n + 3`; senão leia dois nibbles `lo`, `hi`: estado = `(lo | hi << 4) + 17`.
   - **Nó:** `code >> 2` é o "lado especial". Os filhos são gravados **em ordem inversa** (último filho primeiro).
3. Estado 0 = sem pintura (usa o filamento da parte/objeto). Estado N = filamento N.

Subdivisão (vértices do triângulo girados para começar no lado especial `s`: `v0 = t[s]`, `v1 = t[s+1]`, `v2 = t[s+2]`):

| Lados | Pontos médios | Filhos (ordem 0, 1, …) |
|---|---|---|
| 1 | `m = meio(v1, v2)` | `(v0, v1, m)`, `(m, v2, v0)` |
| 2 | `m01 = meio(v0, v1)`, `m02 = meio(v0, v2)` | `(v0, m01, m02)`, `(m01, v1, m02)`, `(v1, v2, m02)` |
| 3 | `m01`, `m12`, `m20` | `(v0, m01, m20)`, `(m01, v1, m12)`, `(m12, v2, m20)`, `(m01, m12, m20)` |

Referência: `TriangleSelector::deserialize`, `serialize` e `perform_split` no código do PrusaSlicer
(o Bambu Studio e o OrcaSlicer herdam o mesmo formato). A implementação aqui foi escrita do zero a partir
dessa descrição e tem testes de ida e volta em `tests/tests.js`.
