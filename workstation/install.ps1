# Dice Workstation installer for Windows (PowerShell 5.1 or newer, Windows 10 1809+).
#
#   irm https://djp7.pythonanywhere.com/workstation/install.ps1 | iex
#
# Dice Workstation is the DiceOS desktop as an app: the same desktop, apps and look, in a window on a
# computer that runs something else (a school PC, say). It isn't an operating system: the computer keeps
# its own, with all its settings and rules.
#
# What this does - no administrator, nothing outside your user folder:
#   1. downloads Dice into  %USERPROFILE%\.dice-workstation\app
#   2. uses this computer's Python (3.9 or newer) if it has one that works; otherwise downloads a private
#      copy into %USERPROFILE%\.dice-workstation\python (the computer's own is left alone)
#   3. makes the `dice` command (in %USERPROFILE%\.dice-workstation\bin, added to your PATH) and puts
#      Dice in your Start menu
#
# It never changes the computer's settings, and doesn't get around anything that whoever looks after it
# has set up: if they don't allow something, Dice says so and stops.
#
# Uninstall:  dice uninstall

& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'   # (downloads are much faster on PowerShell 5.1 without the bar)

  $repo   = if ($env:DICE_REPO)        { $env:DICE_REPO }        else { 'dpatel7-dev/DiceOS' }
  $branch = if ($env:DICE_BRANCH)      { $env:DICE_BRANCH }      else { 'main' }
  $root   = if ($env:DICE_WS_ROOT)     { $env:DICE_WS_ROOT }     else { Join-Path $env:USERPROFILE '.dice-workstation' }
  $site   = if ($env:DICE_SITE)        { $env:DICE_SITE }        else { 'https://djp7.pythonanywhere.com' }
  $update = [bool]$env:DICE_WS_UPDATE
  $binDir = Join-Path $root 'bin'
  $pinned = 'https://github.com/astral-sh/python-build-standalone/releases/download/20241016/cpython-3.12.7%2B20241016'

  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  } catch { }

  function Say([string]$Text) { Write-Host "  > $Text" }

  # Does this Python work, and is it new enough? (Everything Dice's helper uses is built into Python.)
  function Test-Py([string]$Exe) {
    if (-not $Exe -or -not (Test-Path -LiteralPath $Exe)) { return $false }
    if ($Exe -match '\\WindowsApps\\') { return $false }   # (the Store's stand-in, which only offers to install Python)
    try {
      & $Exe -c 'import sys, ssl, json, ctypes, http.server, secrets; sys.exit(0 if sys.version_info >= (3, 9) else 1)' 2>$null | Out-Null
      return ($LASTEXITCODE -eq 0)
    } catch { return $false }
  }

  function Find-Py {
    $c = New-Object System.Collections.Generic.List[string]
    $c.Add((Join-Path $root 'python\python.exe'))
    $cmd = Get-Command python -ErrorAction SilentlyContinue
    if ($cmd) { $c.Add($cmd.Source) }
    $py = Get-Command py -ErrorAction SilentlyContinue
    if ($py) { try { $p = & $py.Source -3 -c 'import sys; print(sys.executable)' 2>$null; if ($LASTEXITCODE -eq 0 -and $p) { $c.Add(([string]$p).Trim()) } } catch { } }
    foreach ($base in @("$env:LOCALAPPDATA\Programs\Python", "$env:ProgramFiles", "${env:ProgramFiles(x86)}")) {
      if ($base -and (Test-Path -LiteralPath $base)) {
        Get-ChildItem -LiteralPath $base -Directory -Filter 'Python3*' -ErrorAction SilentlyContinue | Sort-Object Name -Descending | ForEach-Object { $c.Add((Join-Path $_.FullName 'python.exe')) }
      }
    }
    foreach ($p in $c) { if (Test-Py $p) { return $p } }
    return $null
  }

  if ($update) { $doing = 'Updating' } else { $doing = 'Installing' }
  Write-Host ''
  Write-Host "  $doing Dice Workstation from github.com/$repo"
  Write-Host ''

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('dice-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp -Force | Out-Null
  try {
    # 1. Dice itself: from the website first (some schools block GitHub), then from GitHub ----------------
    Say 'Downloading Dice'
    $src = $null
    $tries = @(@("$site/dice/dice.tar.gz", 'tar'), @("https://github.com/$repo/archive/refs/heads/$branch.zip", 'zip'))
    if ($env:DICE_ARCHIVE_URL) { $tries = @(@($env:DICE_ARCHIVE_URL, $(if ($env:DICE_ARCHIVE_URL -match '\.zip$') { 'zip' } else { 'tar' }))) }
    $n = 0
    foreach ($t in $tries) {
      $n++
      $dir = Join-Path $tmp "unpacked$n"
      New-Item -ItemType Directory -Path $dir -Force | Out-Null
      try {
        $file = Join-Path $tmp "app$n.$($t[1])"
        Invoke-WebRequest -UseBasicParsing -Uri $t[0] -OutFile $file
        if ($t[1] -eq 'zip') { Expand-Archive -Path $file -DestinationPath $dir -Force }
        else { & tar.exe -xzf $file -C $dir 2>$null; if ($LASTEXITCODE -ne 0) { throw 'tar' } }
        # (the archive has the repository in one folder)
        $top = Get-ChildItem -LiteralPath $dir -Directory | Select-Object -First 1
        $cand = if ($top -and -not (Test-Path (Join-Path $dir 'daemon'))) { $top.FullName } else { $dir }
        if ((Test-Path (Join-Path $cand 'daemon\prism.py')) -and (Test-Path (Join-Path $cand 'daemon\dicewin.py')) -and
            (Test-Path (Join-Path $cand 'diceweb\index.html')) -and (Test-Path (Join-Path $cand 'workstation\dice.py'))) { $src = $cand; break }
      } catch { }
    }
    if (-not $src) {
      throw "Couldn't download Dice from the website or from GitHub. Is your internet working? (If both are blocked on this network, Dice Workstation can't be installed here: that's the network's rule.)"
    }
    $version = (Get-Content -LiteralPath (Join-Path $src 'VERSION') -Raw).Trim()
    $have = ''
    try { $have = (Get-Content -LiteralPath (Join-Path $root 'app\VERSION') -Raw).Trim() } catch { }
    if ($update -and $have -eq $version -and (Test-Path (Join-Path $binDir 'dice.cmd'))) {
      Write-Host "  You have the newest Dice Workstation ($version)."
      return
    }

    # 2. Python --------------------------------------------------------------------------------------
    New-Item -ItemType Directory -Path $root -Force | Out-Null
    $py = Find-Py
    if ($py) {
      Say "Using Python $(& $py -c 'import sys; print(sys.version.split()[0])') ($py)"
    } else {
      $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'aarch64' } else { 'x86_64' }
      if (-not [Environment]::Is64BitOperatingSystem) { throw 'Dice Workstation needs 64-bit Windows (or install Python 3.9+ yourself, then run this again).' }
      $target = "$arch-pc-windows-msvc"
      Say "This computer has no Python 3.9+ that works, so Dice gets its own (stays inside $root\python)"
      $url = ''; $want = ''
      try {
        $rel = Invoke-RestMethod -UseBasicParsing -Uri 'https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest'
        $asset = $rel.assets | Where-Object { $_.name -match "^cpython-3\.12\.\d+\+\d+-$target-install_only\.tar\.gz$" } | Select-Object -First 1
        $sums = $rel.assets | Where-Object { $_.name -eq 'SHA256SUMS' } | Select-Object -First 1
        if ($asset) {
          $url = $asset.browser_download_url
          if ($sums) {
            $lines = [string](Invoke-RestMethod -UseBasicParsing -Uri $sums.browser_download_url)
            $m = [regex]::Match($lines, "(?m)^([0-9a-f]{64})\s+" + [regex]::Escape($asset.name) + "\s*$")
            if ($m.Success) { $want = $m.Groups[1].Value }
          }
        }
      } catch { }
      # (GitHub only answers so many questions an hour from one place - a school's, say: then a known one)
      if (-not $url) { $url = "$pinned-$target-install_only.tar.gz" }
      $pyTar = Join-Path $tmp 'python.tar.gz'
      try { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $pyTar } catch { throw "The Python download didn't finish. Please try again." }
      if ($want) {
        $got = (Get-FileHash -LiteralPath $pyTar -Algorithm SHA256).Hash.ToLower()
        if ($got -ne $want) { throw 'The Python download was damaged (its checksum is wrong). Please try again.' }
      }
      $pyDir = Join-Path $tmp 'py'
      New-Item -ItemType Directory -Path $pyDir -Force | Out-Null
      & tar.exe -xzf $pyTar -C $pyDir 2>$null
      if ($LASTEXITCODE -ne 0) { throw "Couldn't unpack Python (this needs Windows 10 version 1803 or newer, which has tar)." }
      if (-not (Test-Py (Join-Path $pyDir 'python\python.exe'))) {
        throw "This computer didn't let the downloaded Python run. Whoever looks after it may not allow programs you download yourself, and Dice won't get around that. You can ask them, or use DiceWeb in the browser instead: $site/dice"
      }
      $priv = Join-Path $root 'python'
      if (Test-Path $priv) { Remove-Item -Recurse -Force $priv }
      Move-Item -Path (Join-Path $pyDir 'python') -Destination $priv
      $py = Join-Path $priv 'python.exe'
    }
    [IO.File]::WriteAllText((Join-Path $root 'python-path'), $py + "`n", (New-Object Text.UTF8Encoding $false))
    [IO.File]::WriteAllText((Join-Path $root 'site'), $site + "`n", (New-Object Text.UTF8Encoding $false))

    # 3. Put it in place -------------------------------------------------------------------------------
    # (what pca reads to tell which version is installed)
    [IO.File]::WriteAllText((Join-Path $src 'package.json'), "{`n  `"name`": `"dice-workstation`",`n  `"version`": `"$version`"`n}`n", (New-Object Text.UTF8Encoding $false))
    $appDir = Join-Path $root 'app'
    $old = Join-Path $root 'app.old'
    if (Test-Path $old) { Remove-Item -Recurse -Force $old -ErrorAction SilentlyContinue }
    if (Test-Path $appDir) { Rename-Item -LiteralPath $appDir -NewName 'app.old' }
    Move-Item -Path $src -Destination $appDir
    if (Test-Path $old) { Remove-Item -Recurse -Force $old -ErrorAction SilentlyContinue }

    New-Item -ItemType Directory -Path $binDir -Force | Out-Null
    # (a batch file is read in the console's own code page, so it's written in that one: a Python in a
    # folder with letters like é in its name still works)
    $oem = [Text.Encoding]::GetEncoding([Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage)
    $launcher = "@echo off`r`nrem Dice Workstation - written by its installer. Safe to delete; install it again to get it back.`r`nsetlocal`r`nset `"DICE_WS_ROOT=%~dp0..`"`r`n`"$py`" `"%DICE_WS_ROOT%\app\workstation\dice.py`" %*`r`nexit /b %ERRORLEVEL%`r`n"
    [IO.File]::WriteAllText((Join-Path $binDir 'dice.cmd'), $launcher, $oem)
    [IO.File]::WriteAllText((Join-Path $root 'launcher'), (Join-Path $binDir 'dice.cmd') + "`n", (New-Object Text.UTF8Encoding $false))

    # Dice in the Start menu: Cubby, and no terminal behind it
    try {
      $ico = Join-Path $root 'Dice.ico'
      & $py (Join-Path $appDir 'workstation\make_icon.py') $ico | Out-Null
      $pyw = Join-Path (Split-Path -Parent $py) 'pythonw.exe'
      if (-not (Test-Path -LiteralPath $pyw)) { $pyw = $py }
      $lnk = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Programs')) 'Dice.lnk'))
      $lnk.TargetPath = $pyw
      $lnk.Arguments = '"' + (Join-Path $appDir 'workstation\dice.py') + '" open'
      $lnk.WorkingDirectory = $root
      if (Test-Path -LiteralPath $ico) { $lnk.IconLocation = "$ico,0" }
      $lnk.Description = 'Dice Workstation: your Dice, on any computer'
      $lnk.Save()
    } catch {
      Say "Couldn't add Dice to the Start menu (that's fine: type dice in a terminal)"
    }

    # PATH, for this user only
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (-not $userPath) { $userPath = '' }
    $parts = @($userPath.Split(';') | Where-Object { $_ })
    if ($parts -notcontains $binDir) { [Environment]::SetEnvironmentVariable('Path', (($parts + $binDir) -join ';'), 'User') }
    if (@($env:Path.Split(';')) -notcontains $binDir) { $env:Path = "$env:Path;$binDir" }

    $v = & (Join-Path $binDir 'dice.cmd') --version
    if ($LASTEXITCODE -ne 0) { throw "Dice was installed but won't start. Try: $binDir\dice.cmd --version" }
    $env:DICE_WORKSTATION = '1'
    & $py -c 'import sys; sys.path.insert(0, sys.argv[1]); import prism' (Join-Path $appDir 'daemon') 2>$null | Out-Null
    $ok = ($LASTEXITCODE -eq 0)
    Remove-Item Env:\DICE_WORKSTATION -ErrorAction SilentlyContinue
    if (-not $ok) { throw "Dice's helper doesn't work with this Python ($py)." }

    if ($update) {
      # (a running Dice moves onto the new one; its window reloads by itself)
      $st = (& (Join-Path $binDir 'dice.cmd') status | Out-String)
      if ($st -match 'is running') { & (Join-Path $binDir 'dice.cmd') restart --quiet | Out-Null }
      Write-Host ''
      Write-Host "  Done. Dice Workstation $version is in." -ForegroundColor Green
      Write-Host ''
      return
    }
    Write-Host ''
    Write-Host "  Done. $v is installed." -ForegroundColor Green
    Write-Host ''
    Write-Host '  Open it:  dice   (or open Dice from the Start menu)'
    Write-Host '  (If "dice" is not found, open a new terminal window first.)'
    Write-Host ''
  } finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  }
}
