# Prepara este clone no Windows (rodar uma vez por máquina):
#   powershell -ExecutionPolicy Bypass -File tools\setup.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

git config core.hooksPath .githooks
Write-Host "OK: Hook do HANDOFF ativado (.githooks/pre-commit)"

$name = git config user.name
$email = git config user.email
if (-not $name -or -not $email) {
  if (Get-Command gh -ErrorAction SilentlyContinue) {
    # Usa o e-mail "noreply" do GitHub, para não expor o e-mail pessoal no repositório público
    $login = gh api user --jq .login
    $id = gh api user --jq .id
    if (-not $name) { git config --global user.name $login }
    if (-not $email) { git config --global user.email "$id+$login@users.noreply.github.com" }
    Write-Host "OK: Git configurado como $login (e-mail noreply do GitHub)"
  } else {
    Write-Host "! Configure nome e e-mail: git config --global user.name 'Seu Nome'; git config --global user.email 'voce@exemplo.com'"
  }
}
Write-Host "Pronto. Para testar: powershell -ExecutionPolicy Bypass -File tools\serve.ps1"
