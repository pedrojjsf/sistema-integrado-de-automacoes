# Mantem o SIA no ar: sobe o daemon (sem janela) e, se ele cair, sobe de novo.
#
# Uso:   powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File bin\supervisor-sia.ps1 [-Config config\lan.yml]
# Parar: bin\parar-sia.cmd  (deixa data\parar.flag; o supervisor ve e nao reinicia)
#
# Nao precisa de administrador. Para subir sozinho ao entrar no Windows: bin\inicio-automatico.cmd
# Registro do que aconteceu: logs\supervisor.log
param(
  [string]$Config = ""
)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
# jar: lib\ no pacote; sia-server\target no codigo-fonte (qualquer versao)
$Jar = Join-Path $Root "lib\sia-server.jar"
if (-not (Test-Path $Jar)) {
  $achado = Get-ChildItem (Join-Path $Root "sia-server\target") -Filter "sia-server-*-all.jar" -ErrorAction SilentlyContinue | Sort-Object Name | Select-Object -Last 1
  if ($achado) { $Jar = $achado.FullName }
}
$Data = Join-Path $Root "data"
$Logs = Join-Path $Root "logs"
$Flag = Join-Path $Data "parar.flag"
$Me = Join-Path $Data "supervisor.pid"
$Log = Join-Path $Logs "supervisor.log"

New-Item -ItemType Directory -Force -Path $Data, $Logs | Out-Null

function Write-Registro([string]$Texto) {
  $linha = "{0:yyyy-MM-dd HH:mm:ss}  {1}" -f (Get-Date), $Texto
  Add-Content -Path $Log -Value $linha -Encoding UTF8
}

if (-not $Config) {
  $lan = Join-Path $Root "config\lan.yml"
  $Config = if (Test-Path $lan) { $lan } else { Join-Path $Root "config\local.yml" }
}
$Config = (Resolve-Path $Config).Path

$Java = "java"
if ($env:JAVA_HOME -and (Test-Path (Join-Path $env:JAVA_HOME "bin\java.exe"))) {
  $Java = Join-Path $env:JAVA_HOME "bin\java.exe"
}
# o Java embutido do pacote (runtime\) vale mais que o instalado na maquina
$Embutido = Join-Path $Root "runtime\bin\java.exe"
if (Test-Path $Embutido) { $Java = $Embutido }

if (-not (Test-Path $Jar)) {
  Write-Registro "jar do daemon nao encontrado ($Jar). No codigo-fonte, rode: mvnw.cmd -DskipTests package"
  exit 1
}

# um supervisor so: se outro esta vivo, este sai
if (Test-Path $Me) {
  $outro = Get-Content $Me -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($outro -and (Get-Process -Id $outro -ErrorAction SilentlyContinue)) {
    Write-Registro "supervisor ja rodando (pid $outro); saindo"
    exit 0
  }
}
Set-Content -Path $Me -Value $PID -Encoding ASCII
Remove-Item $Flag -ErrorAction SilentlyContinue

Write-Registro "supervisor iniciado (pid $PID), config $Config"
$quedasSeguidas = 0
try {
  while ($true) {
    $inicio = Get-Date
    $daemon = Start-Process -FilePath $Java -ArgumentList @("-jar", "`"$Jar`"", "`"$Config`"") `
      -WorkingDirectory $Root -WindowStyle Hidden -PassThru
    Write-Registro "SIA iniciado (pid $($daemon.Id))"
    $daemon.WaitForExit()
    $codigo = $daemon.ExitCode
    $durou = (Get-Date) - $inicio

    if (Test-Path $Flag) {
      Write-Registro "SIA parado pelo usuario (codigo $codigo); supervisor encerrando"
      break
    }

    # caiu: espera e sobe de novo. Se cai logo ao subir (config errada, porta ocupada, lock),
    # espera cada vez mais (ate 10 min) para nao ficar num laco quente.
    if ($durou.TotalMinutes -lt 2) { $quedasSeguidas++ } else { $quedasSeguidas = 0 }
    $espera = [Math]::Min(600, 10 * [Math]::Pow(2, [Math]::Max(0, $quedasSeguidas - 1)))
    Write-Registro ("SIA caiu (codigo {0}, ficou no ar {1:N0} min); nova subida em {2} s" -f $codigo, $durou.TotalMinutes, $espera)
    for ($i = 0; $i -lt $espera; $i++) {
      if (Test-Path $Flag) { break }
      Start-Sleep -Seconds 1
    }
    if (Test-Path $Flag) {
      Write-Registro "parada pedida durante a espera; supervisor encerrando"
      break
    }
  }
}
finally {
  Remove-Item $Me -ErrorAction SilentlyContinue
}
