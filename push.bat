cd /d C:\developing\shift-manager
git push origin main > pushlog.txt 2>&1
echo EXITCODE=%ERRORLEVEL% >> pushlog.txt
