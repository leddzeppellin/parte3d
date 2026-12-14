# Publicação na VPS

O Parte3D roda em <https://parte3d.geniusnexx.duckdns.org> (VPS Oracle, Ubuntu 24.04), além do GitHub Pages.
O app é só de arquivos estáticos: todo o processamento acontece no navegador. O servidor não guarda nenhum modelo.

> O IP da VPS e a chave SSH **não** ficam neste repositório (ele é público). Estão na máquina do usuário.

## Como está montado

```
Internet ──443──▶ caddy (contêiner, /opt/infra/caddy, HTTPS automático)
                    └─ parte3d.geniusnexx.duckdns.org ──▶ parte3d-web:80 (nginx:alpine, rede docker "proxy")
                                                            └─ /opt/apps/parte3d/site  (clone do GitHub, só leitura)
```

Na VPS, em `/opt/apps/parte3d/`:
- `site/`: clone do repositório (branch `main`).
- `docker-compose.yml`: contêiner `parte3d-web` (nginx:alpine) na rede `proxy`, já usada pelos outros apps.
- `default.conf`: nginx. Bloqueia arquivos que começam com ponto (`.git` etc.) e manda `Cache-Control: no-cache`
  em html/js/css, para o navegador pegar a versão nova logo depois de atualizar.
- `atualizar.sh`: traz a versão nova do GitHub para `site/` (roda sozinho a cada minuto; ver abaixo). Não precisa reiniciar nada.

No Caddy (`/opt/infra/caddy/Caddyfile`), o site fica entre os marcadores `# >>> parte3d` e `# <<< parte3d`.
A VPS tem vários outros sites atrás do mesmo Caddy. Ao mexer nele, faça sempre nesta ordem:
1. backup;
2. validar com `docker exec caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`;
3. recarregar com `docker exec caddy caddy reload ...`. Nunca use `restart`, que derruba todos os sites.

## Atualização automática

A VPS confere o GitHub **a cada minuto** e baixa a versão nova sozinha. Depois de um `git push` na `main`,
basta esperar cerca de 1 minuto. Não há chave guardada no GitHub: é a VPS que busca, e o repositório é público.

- `atualizar.sh`: faz `git fetch` e só atualiza se houver commit novo (fast-forward; se alguém editar
  arquivos dentro de `site/` na VPS, a atualização falha em vez de apagar a edição).
- `/etc/systemd/system/parte3d-atualizar.service` roda o script como `ubuntu`.
- `/etc/systemd/system/parte3d-atualizar.timer` dispara a cada 1 min (e 2 min após o boot).

Ver o histórico de atualizações (na VPS):

```sh
journalctl -u parte3d-atualizar --since today | grep atualizado
```

Forçar agora, da máquina com a chave (Windows):

```powershell
ssh -i $env:USERPROFILE\.ssh\oracle_vps.key ubuntu@IP_DA_VPS /opt/apps/parte3d/atualizar.sh
```

Pausar a atualização automática: `sudo systemctl disable --now parte3d-atualizar.timer` (religar com `enable --now`).

Depois, confira em <https://parte3d.geniusnexx.duckdns.org/tests/> (o resultado fica em `window.__results`).

## Chave SSH no Windows

O OpenSSH do Windows recusa chave que outros usuários conseguem ler ("UNPROTECTED PRIVATE KEY FILE").
A cópia em `%USERPROFILE%\.ssh\oracle_vps.key` tem permissão só para o usuário. Para fazer isso em outra máquina:

```powershell
icacls $env:USERPROFILE\.ssh\oracle_vps.key /inheritance:r /grant:r "$($env:USERNAME):(R,W)"
```

No Mac: `chmod 600 ~/.ssh/oracle_vps.key`.

## Remover

```sh
sudo systemctl disable --now parte3d-atualizar.timer
cd /opt/apps/parte3d && sudo docker compose down
# apagar o bloco parte3d do Caddyfile, validar e recarregar o Caddy
```
