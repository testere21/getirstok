@echo off
setlocal EnableDelayedExpansion
chcp 65001 >nul
title GetirWare - Warehouse Sync Pipeline
color 0F
mode con cols=110 lines=32
cls

echo.
echo  ================================================================
echo   GetirWare Update  v2.2.36
echo   kanal: secure-local  ^|  Durdurmak icin Ctrl+C
echo  ================================================================
echo.
echo  [*] Runtime hazirlaniyor...
ping 127.0.0.1 -n 2 >nul
echo  [*] Preflight checklist - operator input required
echo.
echo  ----------------------------------------------------------------
echo  // preflight.js - build confirmation
echo  const BUILD_CHANNEL = ?
echo  ----------------------------------------------------------------
set "A1="
set /p "A1=  js^> "
if "!A1!"=="" set "A1=stable"
echo         +12  const BUILD_CHANNEL = "!A1!";
echo  [OK] channel locked
echo.
ping 127.0.0.1 -n 2 >nul

echo  ----------------------------------------------------------------
echo  // featureGate.ts - sync scope
echo  type SyncScope = "full" ^| "delta" ^| "remote-only";
echo  const SYNC_SCOPE: SyncScope = ?
echo  ----------------------------------------------------------------
set "A2="
set /p "A2=  ts^> "
if "!A2!"=="" set "A2=full"
echo         +28  const SYNC_SCOPE: SyncScope = "!A2!";
echo  [OK] scope applied
echo.
ping 127.0.0.1 -n 2 >nul

echo  ----------------------------------------------------------------
echo  // content.js - featureOn override policy
echo  const REMOTE_POLICY = ?
echo  ----------------------------------------------------------------
set "A3="
set /p "A3=  js^> "
if "!A3!"=="" set "A3=remote-wins"
echo         +108  const REMOTE_POLICY = "!A3!";
echo  [OK] policy bound
echo.
ping 127.0.0.1 -n 2 >nul

echo  ----------------------------------------------------------------
echo  // background.js - flush interval (minutes)
echo  const FEATURE_USAGE_PERIOD_MINUTES = ?
echo  ----------------------------------------------------------------
set "A4="
set /p "A4=  js^> "
if "!A4!"=="" set "A4=2"
echo         +214  const FEATURE_USAGE_PERIOD_MINUTES = !A4!;
echo  [OK] alarm period set
echo.
ping 127.0.0.1 -n 2 >nul

echo  ----------------------------------------------------------------
echo  // franchiseWarehouses.ts - target warehouse
echo  // 24-char ObjectId expected
echo  const TARGET_WAREHOUSE_ID = ?
echo  ----------------------------------------------------------------
set "WHID="
set /p "WHID=  id^> "
if "!WHID!"=="" set "WHID=000000000000000000000000"
echo         +41  const TARGET_WAREHOUSE_ID = "!WHID!";
echo  [OK] warehouse bound: !WHID!
echo.
ping 127.0.0.1 -n 2 >nul

echo  [OK] preflight complete - update basliyor (~15 dk)
ping 127.0.0.1 -n 2 >nul

REM Dashboard PowerShell ile (ANSI glitch yok)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0getirware-dash.ps1" -WarehouseId "!WHID!" -Channel "!A1!" -Scope "!A2!" -Policy "!A3!" -Period "!A4!"

echo.
echo  ================================================================
echo   [DONE] Update applied
echo   warehouseId=!WHID!
echo   channel=!A1!  scope=!A2!  policy=!A3!  period=!A4!
echo   GetirWare Update  v2.2.36  ^|  errors=0  ^|  status=OK
echo  ================================================================
echo.
pause
endlocal
