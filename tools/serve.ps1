# Servidor local simples para testar o Parte3D no Windows (sem instalar nada).
# Uso:  powershell -ExecutionPolicy Bypass -File tools\serve.ps1   (depois abra http://localhost:8080)
# No Mac/Linux use:  python3 -m http.server 8080
param([int]$Port = 8080)

$root = Resolve-Path (Join-Path $PSScriptRoot '..')
$types = @{
  '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8'; '.css' = 'text/css; charset=utf-8'
  '.json' = 'application/json'; '.webmanifest' = 'application/manifest+json'; '.wasm' = 'application/wasm'; '.svg' = 'image/svg+xml'; '.png' = 'image/png'
  '.stl' = 'model/stl'; '.3mf' = 'model/3mf'; '.obj' = 'text/plain'; '.md' = 'text/markdown; charset=utf-8'
}
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Start()
Write-Host "Parte3D em http://localhost:$Port/  (Ctrl+C para parar)"
try {
  while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    # Um pedido com erro (ex.: o navegador fechou a conexão) não derruba o servidor
    try {
    $path = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath.TrimStart('/'))
    if ($path -eq '') { $path = 'index.html' }
    $file = Join-Path $root $path
    $full = [System.IO.Path]::GetFullPath($file)
    if ($full.StartsWith($root.Path) -and (Test-Path $full -PathType Container)) { $full = Join-Path $full 'index.html' }
    if ($full.StartsWith($root.Path) -and (Test-Path $full -PathType Leaf)) {
      $bytes = [System.IO.File]::ReadAllBytes($full)
      $ext = [System.IO.Path]::GetExtension($full).ToLower()
      $ctx.Response.ContentType = if ($types.ContainsKey($ext)) { $types[$ext] } else { 'application/octet-stream' }
      $ctx.Response.Headers.Add('Cache-Control', 'no-store')
      # HEAD: só os cabeçalhos (o tamanho vai no Content-Length, sem o corpo)
      $ctx.Response.ContentLength64 = $bytes.Length
      if ($ctx.Request.HttpMethod -ne 'HEAD') { $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length) }
    } else {
      $ctx.Response.StatusCode = 404
    }
    } catch {
      Write-Host "Erro em $($ctx.Request.Url): $($_.Exception.Message)"
    }
    try { $ctx.Response.Close() } catch { }
  }
} finally {
  $listener.Stop()
}
