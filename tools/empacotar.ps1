# Monta o pacote do SIA para instalar em outro computador Windows, com o Java embutido.
#
# Uso (na raiz do SIA, depois do build):
#   mvnw.cmd -DskipTests package
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\empacotar.ps1
#
# Resultado: dist\sia-<versao>-windows-x64.zip, com
#   runtime\   Java so com o que o SIA e os plugins usam (jlink; nao precisa instalar Java)
#   lib\       sia-server.jar e sia-cli.jar
#   bin\, siad.cmd, sia.cmd   scripts de sempre (acham o runtime\ e o lib\ sozinhos)
#   config\    local.yml e lan.example.yml
#   plugins\, workflows\, LEIA-ME.txt, README.md, LICENSE, versao.txt
#
# Precisa de um JDK 23+ (jlink) em JAVA_HOME. Nao precisa de administrador.
param(
  [string]$Saida = ""
)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if (-not $Saida) { $Saida = Join-Path $Root "dist" }

# --- versao (a do pom raiz) e jars do build ---
$pom = Get-Content (Join-Path $Root "pom.xml") -Raw -Encoding UTF8
if ($pom -notmatch '<artifactId>sia-parent</artifactId>\s*<version>([^<]+)</version>') {
  throw "nao achei a versao no pom.xml"
}
$Versao = $Matches[1]
$Servidor = Join-Path $Root "sia-server\target\sia-server-$Versao-all.jar"
$Cli = Join-Path $Root "sia-cli\target\sia-cli-$Versao-all.jar"
foreach ($jar in @($Servidor, $Cli)) {
  if (-not (Test-Path $jar)) {
    throw "falta $jar. Rode antes: mvnw.cmd -DskipTests package"
  }
}

# --- jlink do JDK ---
$Jdk = $env:JAVA_HOME
if (-not $Jdk -or -not (Test-Path (Join-Path $Jdk "bin\jlink.exe"))) {
  throw "JAVA_HOME precisa apontar para um JDK 23+ (com jlink). Atual: '$Jdk'"
}
$Jlink = Join-Path $Jdk "bin\jlink.exe"

# Java SE inteiro + o que plugins costumam usar: certificado digital (mscapi/cryptoki),
# servidor HTTP proprio (ponte do plugin), charsets e datas em portugues.
$Modulos = @(
  "java.se",
  "jdk.charsets",
  "jdk.crypto.cryptoki",
  "jdk.crypto.ec",
  "jdk.crypto.mscapi",
  "jdk.httpserver",
  "jdk.localedata",
  "jdk.management",
  "jdk.naming.dns",
  "jdk.net",
  "jdk.unsupported",
  "jdk.zipfs"
) -join ","

$Nome = "sia-$Versao"
$Montagem = Join-Path $Saida $Nome
$Zip = Join-Path $Saida "$Nome-windows-x64.zip"
if (Test-Path $Montagem) { Remove-Item $Montagem -Recurse -Force }
if (Test-Path $Zip) { Remove-Item $Zip -Force }
New-Item -ItemType Directory -Force -Path $Montagem | Out-Null

Write-Host "montando o Java embutido (jlink)..."
& $Jlink --add-modules $Modulos --strip-debug --no-header-files --no-man-pages `
  --compress=zip-6 --include-locales=en,pt-BR --output (Join-Path $Montagem "runtime")
if ($LASTEXITCODE -ne 0) { throw "jlink falhou (codigo $LASTEXITCODE)" }

Write-Host "copiando o SIA..."
$lib = New-Item -ItemType Directory -Force -Path (Join-Path $Montagem "lib")
Copy-Item $Servidor (Join-Path $lib "sia-server.jar")
Copy-Item $Cli (Join-Path $lib "sia-cli.jar")

$bin = New-Item -ItemType Directory -Force -Path (Join-Path $Montagem "bin")
Get-ChildItem (Join-Path $Root "bin") -File |
  Where-Object { $_.Extension -in ".cmd", ".ps1" } |
  ForEach-Object { Copy-Item $_.FullName $bin }
foreach ($arquivo in @("siad.cmd", "sia.cmd", "README.md", "LICENSE")) {
  Copy-Item (Join-Path $Root $arquivo) $Montagem
}

$config = New-Item -ItemType Directory -Force -Path (Join-Path $Montagem "config")
foreach ($arquivo in @("local.yml", "lan.example.yml")) {
  Copy-Item (Join-Path $Root "config\$arquivo") $config
}
$fluxos = New-Item -ItemType Directory -Force -Path (Join-Path $Montagem "workflows")
Copy-Item (Join-Path $Root "workflows\exemplo-hello.yml") $fluxos
$plugins = New-Item -ItemType Directory -Force -Path (Join-Path $Montagem "plugins")

$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $plugins "LEIA-ME.txt"),
  "Plugins instalados ficam aqui, um por pasta (plugin.jar + plugin.yml).`r`n" +
  "O jeito mais facil de instalar ou atualizar e pelo console: Plugins > Escolher arquivo .jar.`r`n", $utf8)
[System.IO.File]::WriteAllText((Join-Path $Montagem "versao.txt"),
  "SIA $Versao`r`nmontado em $((Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))`r`n", $utf8)
[System.IO.File]::WriteAllText((Join-Path $Montagem "LEIA-ME.txt"), @"
SIA $Versao - Sistema Integrado de Automacoes

Este pacote ja traz o Java (pasta runtime). Nao precisa instalar nada.

1. Descompacte esta pasta onde o SIA vai morar (ex.: C:\SIA). Evite "Arquivos de Programas":
   o SIA grava banco, logs e plugins dentro da propria pasta.
2. Inicie: de dois cliques em bin\iniciar-sia.cmd e abra http://127.0.0.1:8080
3. Instale os plugins pelo console: Plugins > Escolher arquivo .jar.
4. Para subir sozinho ao entrar no Windows: bin\inicio-automatico.cmd
5. Para usar de outros PCs da rede: copie config\lan.example.yml para config\lan.yml e siga
   a secao "Rede local" do README.md.

Atualizar o SIA: pare o SIA (bin\parar-sia.cmd), descompacte a versao nova em outra pasta e
copie para ela as pastas data, plugins e config (e workflows, se tiver fluxos seus).
"@.Replace("`n", "`r`n").Replace("`r`r`n", "`r`n"), $utf8)

Write-Host "compactando..."
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory(
  $Montagem, $Zip, [System.IO.Compression.CompressionLevel]::Optimal, $true)

$mb = [Math]::Round((Get-Item $Zip).Length / 1MB, 1)
Write-Host "pronto: $Zip ($mb MB)"
