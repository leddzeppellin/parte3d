#!/bin/sh
# Prepara este clone no Mac/Linux (rodar uma vez por máquina):  sh tools/setup.sh
set -e
cd "$(dirname "$0")/.."

git config core.hooksPath .githooks
chmod +x .githooks/pre-commit
echo "✔ Hook do HANDOFF ativado (.githooks/pre-commit)"

if [ -z "$(git config user.name)" ] || [ -z "$(git config user.email)" ]; then
  if command -v gh >/dev/null 2>&1; then
    # Usa o e-mail "noreply" do GitHub, para não expor o e-mail pessoal no repositório público
    login=$(gh api user --jq .login)
    id=$(gh api user --jq .id)
    [ -z "$(git config user.name)" ] && git config --global user.name "$login"
    [ -z "$(git config user.email)" ] && git config --global user.email "$id+$login@users.noreply.github.com"
    echo "✔ Git configurado como $login (e-mail noreply do GitHub)"
  else
    echo "! Configure nome e e-mail: git config --global user.name 'Seu Nome' && git config --global user.email 'voce@exemplo.com'"
  fi
fi
echo "Pronto. Para testar: python3 -m http.server 8080  (e abra http://localhost:8080)"
