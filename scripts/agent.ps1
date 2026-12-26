# Keeps the personal agent running on a Windows PC, for the current user only.
# Needs no administrator rights, opens no port, and never prints .env. Of .env it reads only the
# AGENT_DATA_DIR line, to find the agent's lock file.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\agent.ps1 <command>
#
#   start      build if needed, then start the agent hidden (does nothing if already running)
#   stop       stop the agent (and stay stopped until you run start again)
#   restart    stop, then start
#   status     running or not, since when, and the last lines of the error log
#   install    start it at log on, and check every 5 minutes that it is still running
#   uninstall  remove that check (the agent and its data are left alone)
#
# PowerShell 5.1 compatible. Keep this file plain ASCII.

param([string]$Command = 'status')

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

$Root     = Split-Path -Parent $PSScriptRoot
$DataDir  = Join-Path $Root 'data'
$MainJs   = Join-Path $Root 'dist\src\main.js'
$PidFile  = Join-Path $DataDir 'agent.pid'
$Stopped  = Join-Path $DataDir 'agent.stopped'
$OutLog   = Join-Path $DataDir 'agent.out.log'
$ErrLog   = Join-Path $DataDir 'agent.err.log'
$TaskName = 'PersonalAgent-KeepRunning'
$MaxLog   = 5MB

# The agent's own data folder, as the agent reads it: AGENT_DATA_DIR from the environment wins, else the
# last AGENT_DATA_DIR line of .env, else data\. Only the lock file is looked for there; this script's own
# files (pid, logs, the stopped mark) stay in data\. No other .env line is read, and nothing is printed.
function Get-AgentDataDir {
  $value = [string]$env:AGENT_DATA_DIR
  if ($value.Trim() -eq '') {
    $envFile = Join-Path $Root '.env'
    if (Test-Path -LiteralPath $envFile) {
      foreach ($line in [System.IO.File]::ReadAllLines($envFile)) {
        $m = [regex]::Match($line, '^\s*(?:export\s+)?AGENT_DATA_DIR\s*=\s*(.*)$')
        if (-not $m.Success) { continue }
        $v = $m.Groups[1].Value.Trim()
        $q = [regex]::Match($v, '^([''"`])(.*)\1')
        if ($q.Success) { $v = $q.Groups[2].Value } else { $v = ($v -split '#', 2)[0].Trim() }
        $value = $v
      }
    }
  }
  $value = $value.Trim()
  if ($value -eq '') { return $DataDir }
  if ([System.IO.Path]::IsPathRooted($value)) { return $value }
  return (Join-Path $Root $value)
}
$LockFile = Join-Path (Get-AgentDataDir) 'agent.lock'

function Say([string]$text) { Write-Output $text }

function Read-PidFrom([string]$path) {
  if (-not (Test-Path -LiteralPath $path)) { return 0 }
  $text = (Get-Content -LiteralPath $path -Raw -ErrorAction SilentlyContinue)
  if ($null -eq $text) { return 0 }
  $n = 0
  if ([int]::TryParse($text.Trim(), [ref]$n) -and $n -gt 0) { return $n }
  return 0
}

# True only if $id is a live node.exe running this repo's dist\src\main.js.
# The full path proves it is this repo. A copy started by hand ("npm start") shows a
# relative path, so it also counts if it holds this repo's data\agent.lock.
function Test-IsAgent([int]$id) {
  if ($id -le 0) { return $false }
  $p = Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction SilentlyContinue
  if ($null -eq $p) { return $false }
  if ($p.Name -ne 'node.exe') { return $false }
  $cmd = [string]$p.CommandLine
  if ($cmd -eq '') { return $false }
  $cmp = [System.StringComparison]::OrdinalIgnoreCase
  if ($cmd.IndexOf($MainJs, $cmp) -ge 0) { return $true }
  $relative = ($cmd.IndexOf('dist\src\main.js', $cmp) -ge 0) -or ($cmd.IndexOf('dist/src/main.js', $cmp) -ge 0)
  return ($relative -and ($id -eq (Read-PidFrom $LockFile)))
}

# The pid of the running agent, or 0.
function Get-AgentPid {
  foreach ($id in @((Read-PidFrom $PidFile), (Read-PidFrom $LockFile))) {
    if (Test-IsAgent $id) { return $id }
  }
  return 0
}

function Rotate-Log([string]$path) {
  try {
    if ((Test-Path -LiteralPath $path) -and ((Get-Item -LiteralPath $path).Length -gt $MaxLog)) {
      $old = "$path.1"
      if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Force }
      Move-Item -LiteralPath $path -Destination $old
    }
  } catch {
    Say "Could not rotate $(Split-Path -Leaf $path): $($_.Exception.Message)"
  }
}

function Find-Node {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($null -eq $cmd) { throw 'Node.js was not found. Install Node.js 22.13 or newer, then try again.' }
  return $cmd.Source
}

function Invoke-Build([string]$node) {
  $newestSrc = Get-ChildItem -LiteralPath (Join-Path $Root 'src') -Recurse -File |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ((Test-Path -LiteralPath $MainJs) -and ($null -ne $newestSrc) -and
      ((Get-Item -LiteralPath $MainJs).LastWriteTime -ge $newestSrc.LastWriteTime)) { return }
  if (-not (Test-Path -LiteralPath (Join-Path $Root 'node_modules\typescript'))) {
    throw 'node_modules is missing. Open a terminal in the agent folder and run: npm install'
  }
  Say 'Building...'
  $npm = Join-Path (Split-Path -Parent $node) 'npm.cmd'
  if (-not (Test-Path -LiteralPath $npm)) { $npm = 'npm.cmd' }
  $cmdArgs = '/d /s /c ""' + $npm + '" run build >> data\agent.out.log 2>&1"'
  $p = Start-Process -FilePath $env:ComSpec -ArgumentList $cmdArgs -WorkingDirectory $Root -NoNewWindow -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw 'The build failed. See data\agent.out.log' }
}

function Start-Agent([bool]$auto) {
  if ($auto -and (Test-Path -LiteralPath $Stopped)) { return }  # stopped on purpose: leave it
  if (-not $auto -and (Test-Path -LiteralPath $Stopped)) { Remove-Item -LiteralPath $Stopped -Force }
  $running = Get-AgentPid
  if ($running -gt 0) {
    if (-not $auto) { Say "Already running (process $running)." }
    return
  }
  if (-not (Test-Path -LiteralPath $DataDir)) { New-Item -ItemType Directory -Path $DataDir | Out-Null }
  Rotate-Log $OutLog
  Rotate-Log $ErrLog
  $node = Find-Node
  Invoke-Build $node
  Add-Content -LiteralPath $OutLog -Value "--- starting $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ---"
  # cmd.exe appends both logs (>>). The working directory must be the repo: .env and data\ are found from it.
  $cmdArgs = '/d /s /c ""' + $node + '" --disable-warning=ExperimentalWarning "' + $MainJs + '" >> data\agent.out.log 2>> data\agent.err.log"'
  $shell = Start-Process -FilePath $env:ComSpec -ArgumentList $cmdArgs -WorkingDirectory $Root -WindowStyle Hidden -PassThru
  $nodePid = 0
  for ($i = 0; $i -lt 40 -and $nodePid -eq 0; $i++) {
    Start-Sleep -Milliseconds 250
    $child = Get-CimInstance Win32_Process -Filter "ParentProcessId = $($shell.Id)" -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -eq 'node.exe' } | Select-Object -First 1
    if ($null -ne $child) { $nodePid = [int]$child.ProcessId }
    elseif ($shell.HasExited) { break }
  }
  if ($nodePid -eq 0) { throw 'The agent did not start. See data\agent.err.log' }
  Set-Content -LiteralPath $PidFile -Value $nodePid -Encoding Ascii
  Start-Sleep -Seconds 3
  if (-not (Test-IsAgent $nodePid)) { throw 'The agent stopped right after starting. See data\agent.err.log' }
  if (-not $auto) { Say "Started (process $nodePid)." }
}

function Stop-Agent {
  if (-not (Test-Path -LiteralPath $DataDir)) { New-Item -ItemType Directory -Path $DataDir | Out-Null }
  Set-Content -LiteralPath $Stopped -Value 'stopped on purpose; "start" clears this' -Encoding Ascii
  $id = Get-AgentPid
  if ($id -eq 0) {
    Say 'Not running.'
  } else {
    # Ends this process and its children (Claude Code helpers) by process id only, never by name.
    & taskkill.exe /PID $id /T /F | Out-Null
    for ($i = 0; $i -lt 40 -and (Get-Process -Id $id -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 250 }
    Say "Stopped (process $id)."
  }
  if ((Read-PidFrom $LockFile) -eq $id -and $id -gt 0) { Remove-Item -LiteralPath $LockFile -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $PidFile) { Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue }
}

function Show-Status {
  $id = Get-AgentPid
  if ($id -gt 0) {
    $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($null -ne $proc) { Say "Running (process $id) since $($proc.StartTime)." } else { Say "Running (process $id)." }
  } else {
    Say 'Not running.'
    if (Test-Path -LiteralPath $Stopped) { Say 'It was stopped on purpose. Run start to bring it back.' }
  }
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($null -ne $task) { Say 'Keep-running check: installed.' } else { Say 'Keep-running check: not installed.' }
  if (Test-Path -LiteralPath $ErrLog) {
    Say 'Last lines of data\agent.err.log:'
    Get-Content -LiteralPath $ErrLog -Tail 5
  }
}

function Install-Task {
  $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  $vbs = Join-Path $PSScriptRoot 'run-hidden.vbs'
  $sys = Join-Path $env:SystemRoot 'System32'
  if ((Test-Path -LiteralPath (Join-Path $sys 'wscript.exe')) -and (Test-Path -LiteralPath (Join-Path $sys 'vbscript.dll'))) {
    # wscript runs PowerShell with no window at all, so nothing flashes every 5 minutes.
    $action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('"' + $vbs + '"') -WorkingDirectory $Root
  } else {
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -WorkingDirectory $Root `
      -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $PSCommandPath + '" autostart')
  }
  $atLogOn = New-ScheduledTaskTrigger -AtLogOn -User $user
  $every5  = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
  $desc = 'Starts the personal agent at log on and every 5 minutes if it is not running.'
  try {
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($atLogOn, $every5) -Settings $settings `
      -Principal $principal -Description $desc -Force | Out-Null
    Say 'Installed: the agent starts when you log on, and is checked every 5 minutes.'
  } catch {
    Say "Windows refused the log-on trigger ($($_.Exception.Message)). Using the 5-minute check alone."
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($every5) -Settings $settings `
      -Principal $principal -Description $desc -Force | Out-Null
    Say 'Installed: the agent is checked every 5 minutes, so it comes back within 5 minutes of log on.'
  }
  Start-Agent $false
}

function Uninstall-Task {
  if ($null -ne (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Say 'Removed the keep-running check. The agent was not stopped; run stop for that.'
  } else {
    Say 'The keep-running check was not installed.'
  }
}

try {
  switch ($Command.ToLowerInvariant()) {
    'start'     { Start-Agent $false }
    'autostart' { Start-Agent $true }
    'stop'      { Stop-Agent }
    'restart'   { Stop-Agent; Start-Agent $false }
    'status'    { Show-Status }
    'install'   { Install-Task }
    'uninstall' { Uninstall-Task }
    default     { Say 'Use one of: start, stop, restart, status, install, uninstall'; exit 2 }
  }
} catch {
  Say "Error: $($_.Exception.Message)"
  if ($Command -eq 'autostart') {
    try { Add-Content -LiteralPath $ErrLog -Value "[keep-running check $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $($_.Exception.Message)" } catch { }
  }
  exit 1
}
