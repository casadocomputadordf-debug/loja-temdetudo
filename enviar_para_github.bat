@echo off
cd /d "%~dp0"
echo Enviando Loja TemDeTudo para o GitHub...
git branch -M main
git push -u origin main --force
echo.
echo Se apareceu "Branch 'main' set up to track 'origin/main'", deu tudo certo!
pause
