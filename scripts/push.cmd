@echo off
rem Envia a branch para o repositorio remoto.
rem
rem Existe porque o git do NEXEL vive em %LOCALAPPDATA%\nexel\tools e nao
rem esta no PATH do sistema -- num terminal novo, `git` nao existe. Sem o
rem `mingw64\bin` no PATH o Git Credential Manager tambem nao e encontrado, e
rem o push falha sem conseguir autenticar.
rem
rem Uso (a partir da raiz do projeto):
rem
rem   scripts\push.cmd [branch]
rem
rem O Git Credential Manager abre a autenticacao no navegador quando a
rem credencial ainda nao esta guardada.

setlocal EnableExtensions

set "GITEXE="
set "GCMBIN="

rem --- Onde procurar o git -----------------------------------------------
rem O candidato do sandbox do Claude aparece porque, nesta maquina, as
rem ferramentas foram instaladas em %LOCALAPPDATA%\Packages\...\LocalCache.
rem -----------------------------------------------------------------------

call :try_git "%LOCALAPPDATA%\nexel\tools"
if not defined GITEXE call :try_git "%ProgramFiles%\Git"
if not defined GITEXE call :try_git "%ProgramFiles(x86)%\Git"
if not defined GITEXE call :try_git "%LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Local\nexel\tools"

if not defined GITEXE (
  echo.
  echo Nao encontrei o git. Procurei em:
  echo   %LOCALAPPDATA%\nexel\tools
  echo   %ProgramFiles%\Git
  echo   %LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Local\nexel\tools
  echo.
  echo Instale o Git, ou rode scripts\setup-tools.ps1.
  exit /b 1
)

set "PATH=%GITEXE%;%GCMBIN%;%PATH%"

cd /d "%~dp0.."

set "BRANCH=%~1"
if "%BRANCH%"=="" set "BRANCH=main"

echo Enviando %BRANCH% para o repositorio remoto.
echo.
git push -u origin %BRANCH%
set "CODE=%ERRORLEVEL%"

echo.
if "%CODE%"=="0" (
  echo Push concluido.
) else (
  echo Push falhou ^(codigo %CODE%^).
)

exit /b %CODE%

rem ------------------------------------------------------------------------
rem Procura o git em uma raiz e define GITEXE e GCMBIN.
rem ------------------------------------------------------------------------
:try_git
if exist "%~1\git\cmd\git.exe" (
  set "GITEXE=%~1\git\cmd"
  set "GCMBIN=%~1\git\mingw64\bin"
)
exit /b 0
