@echo off
rem 磐石 IDE 启动器：安装根 = 本文件所在目录（宿主用「启动时的当前目录」当安装根）
cd /d "%~dp0"

where jishi >nul 2>nul
if errorlevel 1 goto nojishi

rem 透传全部参数：启动.cmd [工作区] [--无窗口] [--端口 N] [--停文件 路径]
jishi "src\主程序.jsh" %*
if errorlevel 1 goto runfailed
exit /b 0

:nojishi
echo.
echo [磐石 IDE] 没找到 jishi 命令。
echo             基石语言运行时需要先安装，并把它放进 PATH。
echo             装好后重开一个终端，再运行本文件。
echo.
pause
exit /b 1

:runfailed
echo.
echo [磐石 IDE] 宿主异常退出，上面是它最后打出来的几行。
pause
exit /b 1