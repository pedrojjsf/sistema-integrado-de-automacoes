# Troca a versao do SIA em todo o projeto (poms, archetype, exemplo e documentacao).
#
# Uso:  powershell -NoProfile -ExecutionPolicy Bypass -File tools\nova-versao.ps1 1.2.0
#       (ou 1.2.0-SNAPSHOT durante o desenvolvimento)
#
# A versao do pom raiz e a unica fonte: o build grava ela no SIA (/api/health, rodape do
# console, sia-cli --version) e no nome do pacote. Plugins comparam com ela em requires-sia.
param(
  [Parameter(Mandatory = $true)][string]$Nova
)

$ErrorActionPreference = "Stop"
if ($Nova -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$') {
  throw "versao invalida: '$Nova' (use x.y.z ou x.y.z-SNAPSHOT)"
}

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$pomRaiz = Get-Content (Join-Path $Root "pom.xml") -Raw -Encoding UTF8
# a versao do proprio pom raiz: a primeira <version> depois do <artifactId>sia-parent</artifactId>
if ($pomRaiz -notmatch '<artifactId>sia-parent</artifactId>\s*<version>([^<]+)</version>') {
  throw "nao achei a versao do pom raiz"
}
$Atual = $Matches[1]
if ($Atual -eq $Nova) {
  Write-Host "ja esta em $Nova"
  exit 0
}

$arquivos = @(
  Get-ChildItem -Path $Root -Recurse -Filter pom.xml -File |
    Where-Object { $_.FullName -notmatch '\\(target|node_modules|\.git)\\' }
) + @(
  "README.md",
  "docs\PLUGIN_GUIDE.md"
) | ForEach-Object { if ($_ -is [string]) { Get-Item (Join-Path $Root $_) -ErrorAction SilentlyContinue } else { $_ } } |
  Where-Object { $_ }

$utf8 = New-Object System.Text.UTF8Encoding($false)
$trocados = 0
foreach ($arquivo in $arquivos) {
  $texto = [System.IO.File]::ReadAllText($arquivo.FullName, $utf8)
  if ($texto.Contains($Atual)) {
    [System.IO.File]::WriteAllText($arquivo.FullName, $texto.Replace($Atual, $Nova), $utf8)
    $trocados++
    Write-Host ("  {0}" -f $arquivo.FullName.Substring($Root.Length + 1))
  }
}
Write-Host "versao $Atual -> $Nova em $trocados arquivo(s)"
