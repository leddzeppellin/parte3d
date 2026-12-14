# Trabalhar entre máquinas (PC do serviço, PC de casa, Mac)

O GitHub guarda a versão oficial. Cada máquina tem uma cópia (clone). A regra é simples:
**começou → `git pull`; terminou → commit + `git push`.** O `HANDOFF.md` conta para a próxima
máquina (e para o Claude) onde o trabalho parou.

```
 PC do serviço ──push──▶  GitHub  ◀──push── PC de casa / Mac
               ◀──pull──          ──pull──▶
```

## 1. Preparar uma máquina nova (uma vez só)

### Windows
```powershell
winget install --id Git.Git -e
winget install --id GitHub.cli -e
```
Feche e abra o terminal. Depois:
```powershell
gh auth login --web
git clone https://github.com/leddzeppellin/parte3d.git
cd parte3d
powershell -ExecutionPolicy Bypass -File tools\setup.ps1
```

### Mac
```bash
xcode-select --install          # instala o git
brew install gh                 # se não tiver Homebrew: https://brew.sh
gh auth login --web
git clone https://github.com/leddzeppellin/parte3d.git
cd parte3d
sh tools/setup.sh
```

O `setup` liga o hook que exige o HANDOFF.md atualizado em cada commit e configura o nome/e-mail do Git,
se ainda não estiverem configurados.

Para usar o Claude Code: abra o app do Claude, aba **Code**, escolha a pasta `parte3d` e diga
*"leia o HANDOFF.md e vamos continuar"*.

## 2. Dia a dia

Ao **começar**:
```bash
git pull
```

Ao **terminar** (ou peça ao Claude: *"atualiza o handoff, faz o commit e o push"*):
```bash
git add -A
git commit -m "Descreve o que mudou"
git push
```

> O commit é recusado se o `HANDOFF.md` não fizer parte dele. Isso é proposital: garante que a outra máquina
> saiba o que foi feito. Para um commit trivial (ex.: corrigir um erro de digitação), use
> `SKIP_HANDOFF=1 git commit ...` (Mac) ou `$env:SKIP_HANDOFF=1; git commit ...` (Windows).

## 3. Se esquecer o push em uma máquina

Na outra máquina você não vai ver o trabalho. Volte à primeira, faça `git push`, e na segunda `git pull`.
Se as duas mudaram o mesmo arquivo, o `git pull` pode pedir para resolver um conflito: nesse caso, peça ajuda ao Claude
(*"resolve o conflito do git pull"*). Ele mostra as duas versões antes de decidir.

## 4. Versões publicadas (GitHub Pages)

O site publicado é a branch `main`. Tudo que for enviado (`git push`) para `main` aparece no link em 1 ou 2 minutos.
Para experimentos maiores, use uma branch (`git switch -c nome-da-ideia`) e junte na `main` quando estiver pronto.
