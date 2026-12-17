@echo off
rem Sobe o daemon do SIA em primeiro plano. Uso: siad.cmd [config.yml]
rem Para subir em segundo plano com janela propria: sia.cmd start
setlocal EnableExtensions
set "ROOT=%~dp0"
rem jar: lib\ no pacote; sia-server\target no codigo-fonte (qualquer versao)
set "JAR=%ROOT%lib\sia-server.jar"
if not exist "%JAR%" for %%J in ("%ROOT%sia-server\target\sia-server-*-all.jar") do set "JAR=%%~fJ"

rem Java: o embutido do pacote (runtime\), senao o JAVA_HOME, senao o do PATH
set "JAVA_EXE=java"
if defined JAVA_HOME if exist "%JAVA_HOME%\bin\java.exe" set "JAVA_EXE=%JAVA_HOME%\bin\java.exe"
if exist "%ROOT%runtime\bin\java.exe" set "JAVA_EXE=%ROOT%runtime\bin\java.exe"

if not exist "%JAR%" (
  echo [erro] jar do daemon nao encontrado:
  echo        %JAR%
  echo        no codigo-fonte, rode: mvnw.cmd -DskipTests package
  goto :erro
)

set "CONFIG=%~1"
if "%CONFIG%"=="" set "CONFIG=%ROOT%config\local.yml"
if not exist "%CONFIG%" (
  echo [erro] configuracao nao encontrada: %CONFIG%
  goto :erro
)

rem Caminhos do config (data/sia.db, plugins, logs) sao relativos: roda sempre da raiz do SIA,
rem senao, aberto de outra pasta (ex.: bin), ele cria um banco vazio e nao acha os plugins.
for %%F in ("%CONFIG%") do set "CONFIG=%%~fF"
cd /d "%ROOT%"
"%JAVA_EXE%" -jar "%JAR%" "%CONFIG%"
if errorlevel 1 goto :erro
endlocal
exit /b 0

:erro
echo.
echo [erro] o SIA nao subiu. A mensagem acima explica o motivo.
echo        lock travado? confira data\sia.db.lock e se existe processo java rodando.
echo.
pause
exit /b 1
