@echo off
rem Autentica no GitHub pelo fluxo de codigo de dispositivo.
rem
rem Existe porque o fluxo OAuth do Git Credential Manager depende de um
rem callback HTTP local (http://localhost:<porta>) para receber o token.
rem Quando essa porta nao abre -- o que acontece se o GCM rodar num
rem ambiente sem listener -- o usuario autoriza no navegador, mas o token
rem nunca volta, e o push fica pendurado para sempre.
rem
rem O fluxo por codigo nao usa listener nenhum: o GCM imprime um endereco
rem e um codigo, o usuario abre o endereco, digita o codigo, e o GCM busca
rem o token pela API.
rem
rem Uso (a partir da raiz do projeto):
rem
rem   scripts\gh-login.cmd

setlocal EnableExtensions

set "GITEXE="
set "GCMEXE="

rem --- Onde estao as ferramentas -------------------------------------------
rem Sem rotulos (`call :label`): em arquivos .cmd eles so funcionam com
rem quebras CRLF, e um arquivo com LF da "o sistema nao pode localizar o
rem rotulo em lote especificado".
rem -----------------------------------------------------------------------

if not defined GITEXE if exist "%LOCALAPPDATA%\nexel\tools\git\cmd\git.exe" set "GITEXE=%LOCALAPPDATA%\nexel\tools\git\cmd"
if not defined GITEXE if exist "%ProgramFiles%\Git\git\cmd\git.exe" set "GITEXE=%ProgramFiles%\Git\git\cmd"
if not defined GITEXE if exist "%LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Local\nexel\tools\git\cmd\git.exe" set "GITEXE=%LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Local\nexel\tools\git\cmd"

if not defined GCMEXE if exist "%GITEXE%\..\ucrt64\bin\git-credential-manager.exe" set "GCMEXE=%GITEXE%\..\ucrt64\bin"
if not defined GCMEXE if exist "%GITEXE%\..\mingw64\bin\git-credential-manager.exe" set "GCMEXE=%GITEXE%\..\mingw64\bin"

if not defined GCMEXE (
  echo.
  echo Git Credential Manager nao encontrado.
  echo Procurei ao lado do git, em:
  echo   %GITEXE%\ucrt64\bin
  echo   %GITEXE%\mingw64\bin
  exit /b 1
)

set "PATH=%GITEXE%;%GCMEXE%;%PATH%"

echo.
echo Autenticando no GitHub por codigo de dispositivo.
echo Abra o endereco abaixo, digite o codigo e confirme.
echo.
git-credential-manager github login --device --username limafats18-creator --force
set "CODE=%ERRORLEVEL%"

echo.
if "%CODE%"=="0" (
  echo Login concluido.
) else (
  echo Login nao concluido ^(codigo %CODE%^).
)

exit /b %CODE%
