@echo off
rem 磐石 IDE 启动器：安装根 = 本文件所在目录（宿主用「启动时的当前目录」当安装根）
rem 0.1.1：基石 0.4.1 起安装位置可配置，PATH 没刷新时按常见位置逐个找 jishi
cd /d "%~dp0"

set "JISHI_EXE="
where jishi >nul 2>nul
if not errorlevel 1 set "JISHI_EXE=jishi"
if not defined JISHI_EXE if exist "%ProgramFiles%\基石\bin\jishi.exe" set "JISHI_EXE=%ProgramFiles%\基石\bin\jishi.exe"
if not defined JISHI_EXE if defined JISHI_HOME if exist "%JISHI_HOME%\bin\jishi.exe" set "JISHI_EXE=%JISHI_HOME%\bin\jishi.exe"
if not defined JISHI_EXE if exist "%USERPROFILE%\.jishi\bin\jishi.exe" set "JISHI_EXE=%USERPROFILE%\.jishi\bin\jishi.exe"
if not defined JISHI_EXE if exist "%LOCALAPPDATA%\Programs\jishi\bin\jishi.exe" set "JISHI_EXE=%LOCALAPPDATA%\Programs\jishi\bin\jishi.exe"
if not defined JISHI_EXE goto nojishi

rem 透传全部参数：启动.cmd [工作区或.jsh文件] [--无窗口] [--端口 N] [--停文件 路径]
"%JISHI_EXE%" "src\主程序.jsh" %*
if errorlevel 1 goto runfailed
exit /b 0

:nojishi
echo.
echo [磐石 IDE] 没找到 jishi 命令（需要基石语言 0.4.1 及以上）。
echo             请先安装基石：运行发行包里的 install.ps1，
echo             或把 jishi 安装目录（如 C:\Program Files\基石\bin）加进 PATH，
echo             装好后重开一个终端，再运行本文件。
echo.
pause
exit /b 1

:runfailed
echo.
echo [磐石 IDE] 宿主异常退出。若日志提示窗口打不开，请安装
echo             Microsoft Edge WebView2 Runtime（Evergreen）后重试。
echo             上面是宿主最后打出来的几行。
pause
exit /b 1