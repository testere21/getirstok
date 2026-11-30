param(
  [string]$WarehouseId = "000000000000000000000000",
  [string]$Channel = "stable",
  [string]$Scope = "full",
  [string]$Policy = "remote-wins",
  [string]$Period = "2"
)

$ErrorActionPreference = "SilentlyContinue"
$Host.UI.RawUI.WindowTitle = "GetirWare - Warehouse Sync Pipeline"
$version = "v2.2.36"

function Write-Bar([string]$label, [int]$pct, [ConsoleColor]$color, [string]$suffix) {
  if ($pct -lt 0) { $pct = 0 }
  if ($pct -gt 100) { $pct = 100 }
  $filled = [math]::Floor($pct * 40 / 100)
  $bar = ("#" * $filled) + ("-" * (40 - $filled))
  Write-Host -NoNewline "  "
  Write-Host -NoNewline $label -ForegroundColor $color
  Write-Host -NoNewline "  ["
  Write-Host -NoNewline $bar -ForegroundColor $color
  Write-Host -NoNewline "]  "
  Write-Host -NoNewline ("{0}%" -f $pct) -ForegroundColor White
  Write-Host ("  " + $suffix) -ForegroundColor DarkGray
}

function Push-Log([System.Collections.Generic.Queue[string]]$q, [string]$line) {
  $q.Enqueue($line)
  while ($q.Count -gt 5) { [void]$q.Dequeue() }
}

$logs = New-Object "System.Collections.Generic.Queue[string]"
1..5 | ForEach-Object { Push-Log $logs " " }

$total = 100
$step = 0
$pipe1 = 0
$pipe2 = 0
$pipe1done = $false
$pipe2done = $false
if ($WarehouseId.Length -gt 12) {
  $whShort = $WarehouseId.Substring(0, 12) + "..."
} else {
  $whShort = $WarehouseId
}

# Single-quoted so PowerShell does not parse JS (! $ ?)
$codeLines = @(
  ('const id = normalizeWarehouseId(''' + $whShort + ''');'),
  'if (!WH.isKnownWarehouse(warehouseId)) return;',
  'featureCache = { id, features: WH.featuresFor(id, overrides) };',
  'await chrome.storage.local.set({ lastWarehouseId: id });',
  'const res = await fetch(API_BASE + "/api/extension-remote-features");',
  'if (remoteWh && remoteWh[name] === false) return false;',
  ('// channel=' + $Channel + ' scope=' + $Scope + ' policy=' + $Policy),
  ('chrome.alarms.create("remote-features", { periodInMinutes: ' + $Period + " });"),
  'await flushFeatureUsage().catch(function () {});',
  'return featureCache.features[name] === true;'
)

function Get-LogLine([int]$stepNum, [int]$totalNum, [string]$wh) {
  $stamp = Get-Date -Format "H:mm:ss"
  $ms = Get-Random -Minimum 20 -Maximum 200
  $age = Get-Random -Minimum 500 -Maximum 50000
  $r = Get-Random -Maximum 10
  switch ($r) {
    0 { return "[$stamp] UPDATE   applying chunk #$stepNum/$totalNum         status=OK" }
    1 { return "[$stamp] FETCH    /warehouse/$wh/sync   200  ${ms}ms" }
    2 { return "[$stamp] CACHE    remoteFeatureOverrides           age=${age}ms" }
    3 { return "[$stamp] TOKEN    oidc pipeline                    idle  skew=ok" }
    4 { return "[$stamp] STORAGE  chrome.storage.local             write=ok" }
    5 { return "[$stamp] CONTENT  decorate / featureOn             pass" }
    6 { return "[$stamp] ALARM    scheduler soft-reload            ok" }
    7 { return "[$stamp] VERIFY   warehouse path match             true" }
    8 { return "[$stamp] WARN     retry queued                     code=429  backoff=${ms}ms" }
    default { return "[$stamp] WARN     stale cache detected             refresh" }
  }
}

function Draw-Dashboard {
  param($pct, $stepNum, $totalNum, $p1, $p2, $p1done, $p2done, $logArr)

  Clear-Host
  Write-Host ""
  Write-Host "  ================================================================" -ForegroundColor Cyan
  Write-Host -NoNewline "   GetirWare Update  " -ForegroundColor White
  Write-Host -NoNewline $script:version -ForegroundColor White
  Write-Host -NoNewline "   warehouse=" -ForegroundColor DarkGray
  Write-Host $WarehouseId -ForegroundColor Cyan
  Write-Host ("   channel={0}  scope={1}  policy={2}   Ctrl+C = durdur" -f $Channel, $Scope, $Policy) -ForegroundColor DarkGray
  Write-Host "  ================================================================" -ForegroundColor Cyan
  Write-Host ""

  Write-Bar "UPDATE" $pct Yellow ("chunk {0}/{1}" -f $stepNum, $totalNum)

  if ($p1done) {
    Write-Bar "PIPELINE-1" 100 Green "COMPLETE"
  } else {
    Write-Bar "PIPELINE-1" $p1 Magenta "phase 1"
  }

  if ($p1done) {
    if ($p2done) {
      Write-Bar "PIPELINE-2" 100 Green "COMPLETE"
    } else {
      Write-Bar "PIPELINE-2" $p2 Blue "phase 2"
    }
  }

  Write-Host ""
  Write-Host "  ----------------------------------------------------------------" -ForegroundColor DarkGray
  foreach ($line in $logArr) {
    if ($line -match "WARN") {
      Write-Host ("  " + $line) -ForegroundColor Red
    } elseif ($line -match "^\s+\d+\|") {
      if ($line -match "return false|isKnownWarehouse") {
        Write-Host ("  " + $line) -ForegroundColor Red
      } else {
        Write-Host ("  " + $line) -ForegroundColor DarkGray
      }
    } elseif ($line -match "UPDATE") {
      Write-Host ("  " + $line) -ForegroundColor Yellow
    } elseif ($line -match "FETCH|CONTENT") {
      Write-Host ("  " + $line) -ForegroundColor Cyan
    } elseif ($line -match "VERIFY|status=OK| pass") {
      Write-Host ("  " + $line) -ForegroundColor Green
    } elseif ($line -match "TOKEN") {
      Write-Host ("  " + $line) -ForegroundColor Yellow
    } else {
      Write-Host ("  " + $line) -ForegroundColor Gray
    }
  }
  Write-Host "  ----------------------------------------------------------------" -ForegroundColor DarkGray
}

# ~15 dk: 100 adim x 9 tick x ~1 sn
try {
  while ($step -lt $total) {
    $step++
    $pct = [math]::Min(100, [int]($step * 100 / $total))

    for ($k = 1; $k -le 9; $k++) {
      if (-not $pipe1done) {
        $pipe1++
        if ($pipe1 -ge 100) { $pipe1 = 100; $pipe1done = $true }
      } elseif (-not $pipe2done) {
        $pipe2++
        if ($pipe2 -ge 100) { $pipe2 = 100; $pipe2done = $true }
      }

      if ($k -eq 2 -or $k -eq 5 -or $k -eq 8) {
        $ln = 200 + $step + (Get-Random -Maximum 40)
        $code = $codeLines | Get-Random
        Push-Log $logs ("        {0}|  {1}" -f $ln, $code)
      } else {
        Push-Log $logs (Get-LogLine $step $total $whShort)
      }

      Draw-Dashboard $pct $step $total $pipe1 $pipe2 $pipe1done $pipe2done @($logs)
      Start-Sleep -Milliseconds 1000
    }
  }
} catch {
  # Ctrl+C
}
