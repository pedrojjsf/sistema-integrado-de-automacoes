@echo off
rem Faz o SIA subir sozinho quando este usuario entra no Windows (sem administrador):
rem cria um atalho na pasta "Inicializar" do usuario que roda o supervisor sem janela.
rem
rem   inicio-automatico.cmd            liga
rem   inicio-automatico.cmd remover    desliga
rem   inicio-automatico.cmd agora      liga e ja sobe o SIA pelo supervisor
setlocal EnableExtensions
set "ROOT=%~dp0..\"
for %%F in ("%ROOT%") do set "ROOT=%%~fF"
set "SUP=%ROOT%bin\supervisor-sia.ps1"
set "ATALHO=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\SIA - supervisor.lnk"

if /i "%~1"=="remover" (
  del "%ATALHO%" >nul 2>&1
  echo inicio automatico desligado
  goto :fim
)

powershell -NoProfile -Command ^
  "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:ATALHO);" ^
  "$s.TargetPath = 'powershell.exe';" ^
  "$s.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"' + $env:SUP + '\"';" ^
  "$s.WorkingDirectory = $env:ROOT;" ^
  "$s.WindowStyle = 7;" ^
  "$s.Description = 'Mantem o SIA no ar';" ^
  "$s.Save()"
if errorlevel 1 (
  echo [erro] nao foi possivel criar o atalho em %ATALHO%
  goto :fim
)
echo inicio automatico ligado: o SIA sobe ao entrar no Windows
echo registro do supervisor: %ROOT%logs\supervisor.log

if /i "%~1"=="agora" (
  start "" /min powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%SUP%"
  echo supervisor iniciado
)
:fim
endlocal
exit /b 0
