param(
    [switch]$SeparateWindows,
    [switch]$NoReload,
    [switch]$CheckOnly
)

$ErrorActionPreference = "Stop"

$Root = $PSScriptRoot
$AiDir = Join-Path $Root "Backend\Ai-services"
$ServerDir = Join-Path $Root "Backend\server"
$FrontendDir = Join-Path $Root "Frontend"
$ToolsMcp = Join-Path $Root "Backend\mcp-server\server.py"
$MongoMcp = Join-Path $Root "Backend\mongodb-mcp-server\server.py"
$SqlMcp = Join-Path $Root "Backend\sql-mcp-server\server.py"
$GithubMcp = Join-Path $Root "Backend\github-mcp-server\server.py"
$WorkspaceMcp = Join-Path $Root "Backend\workspace-mcp-server\server.py"
$BrowserMcp = Join-Path $Root "Backend\browser-mcp-server\server.py"
$WebMcp = Join-Path $Root "Backend\web-mcp-server\server.py"
$CommsMcp = Join-Path $Root "Backend\comms-mcp-server\server.py"
$LtmMcp = Join-Path $Root "Backend\memory-mcp-server\server.py"

$RequiredPaths = @(
    (Join-Path $AiDir "main.py"),
    $ToolsMcp,
    $MongoMcp,
    $SqlMcp,
    $GithubMcp,
    $WorkspaceMcp,
    $BrowserMcp,
    $WebMcp,
    $CommsMcp,
    $LtmMcp,
    (Join-Path $ServerDir "package.json"),
    (Join-Path $FrontendDir "package.json")
)

foreach ($Path in $RequiredPaths) {
    if (-not (Test-Path -LiteralPath $Path)) {
        Write-Error "Required file not found: $Path"
        exit 1
    }
}

function Find-VirtualPython {
    if ($env:CONDA_PREFIX -and (Split-Path -Leaf $env:CONDA_PREFIX) -eq "virtual") {
        $ActivePy = Join-Path $env:CONDA_PREFIX "python.exe"
        if (Test-Path -LiteralPath $ActivePy) {
            return $ActivePy
        }
    }

    $Candidates = @(
        "C:\Users\KAILASH\anaconda3\envs\virtual\python.exe",
        "C:\Users\KAILASH\miniconda3\envs\virtual\python.exe",
        (Join-Path $env:USERPROFILE "anaconda3\envs\virtual\python.exe"),
        (Join-Path $env:USERPROFILE "miniconda3\envs\virtual\python.exe"),
        "C:\ProgramData\anaconda3\envs\virtual\python.exe",
        "C:\ProgramData\miniconda3\envs\virtual\python.exe"
    )

    foreach ($Candidate in $Candidates) {
        if (Test-Path -LiteralPath $Candidate) {
            return $Candidate
        }
    }

    $CondaCmd = Get-Command conda -ErrorAction SilentlyContinue
    if ($CondaCmd) {
        $CondaBase = (& conda info --base 2>$null | Select-Object -First 1)
        if ($CondaBase) {
            $CondaPy = Join-Path $CondaBase.Trim() "envs\virtual\python.exe"
            if (Test-Path -LiteralPath $CondaPy) {
                return $CondaPy
            }
        }
    }

    return $null
}

function Test-TcpPort {
    param(
        [string]$HostName,
        [int]$Port,
        [int]$TimeoutMs = 1200
    )
    $Client = New-Object System.Net.Sockets.TcpClient
    try {
        $Async = $Client.BeginConnect($HostName, $Port, $null, $null)
        if (-not $Async.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
            return $false
        }
        $Client.EndConnect($Async)
        return $true
    } catch {
        return $false
    } finally {
        $Client.Close()
    }
}

function Get-EnvKeyNames {
    param([string]$EnvFilePath)
    $Keys = @{}
    if (-not (Test-Path -LiteralPath $EnvFilePath)) {
        return $Keys
    }
    foreach ($Line in (Get-Content -LiteralPath $EnvFilePath)) {
        $Trimmed = $Line.Trim()
        if (-not $Trimmed -or $Trimmed.StartsWith("#")) { continue }
        $Eq = $Trimmed.IndexOf("=")
        if ($Eq -gt 0) {
            $Key = $Trimmed.Substring(0, $Eq).Trim()
            $Val = $Trimmed.Substring($Eq + 1).Trim()
            $Keys[$Key] = ($Val.Length -gt 0)
        }
    }
    return $Keys
}

function Stop-ProcessGracefully {
    param(
        [System.Diagnostics.Process]$Proc,
        [int]$GraceMs = 2000
    )
    if ($null -eq $Proc -or $Proc.HasExited) { return }
    try {
        & taskkill.exe /PID $Proc.Id /T /F 2>$null | Out-Null
    } catch {}
}

$PythonExe = Find-VirtualPython
if (-not $PythonExe) {
    Write-Error "Could not locate Python in conda environment 'virtual'. Activate or create it first."
    exit 1
}

$NpmCmd = (Get-Command npm.cmd -ErrorAction SilentlyContinue).Source
if (-not $NpmCmd) {
    $NpmCmd = (Get-Command npm -ErrorAction SilentlyContinue).Source
}
if (-not $NpmCmd) {
    Write-Error "Could not locate npm in PATH. Please install Node.js."
    exit 1
}

$NodeCmd = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $NodeCmd) {
    $NodeCmd = (Get-Command node -ErrorAction SilentlyContinue).Source
}
if (-not $NodeCmd) {
    Write-Error "Could not locate node in PATH. Please install Node.js."
    exit 1
}

if ($NoReload) {
    $AiArgs = @("-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", "8000")
    $ServerExe = $NodeCmd
    $ServerArgs = @("server.js")
    $ServerCmdText = "node server.js"
} else {
    $AiArgs = @("-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", "8000", "--reload")
    $ServerExe = $NpmCmd
    $ServerArgs = @("run", "dev")
    $ServerCmdText = "npm run dev"
}

$MongoUp = Test-TcpPort -HostName "127.0.0.1" -Port 27017

if ($CheckOnly) {
    $Issues = 0
    Write-Host ""
    Write-Host "=== ChatGun Diagnostic Check (-CheckOnly) ===" -ForegroundColor Cyan

    Write-Host "[OK] Python (virtual): $PythonExe" -ForegroundColor Green
    $PyCheck = & $PythonExe -c "import fastapi, langgraph, mcp, pymongo, chromadb; print('OK')" 2>&1
    if ($LASTEXITCODE -eq 0) {
        Write-Host "[OK] Required Python packages imported cleanly" -ForegroundColor Green
    } else {
        Write-Host "[FAIL] Missing Python package(s): $PyCheck" -ForegroundColor Red
        $Issues++
    }

    $NodeVer = & $NodeCmd --version
    Write-Host "[OK] Node.js: $NodeVer" -ForegroundColor Green

    if ($MongoUp) {
        Write-Host "[OK] MongoDB reachable on 127.0.0.1:27017" -ForegroundColor Green
    } else {
        Write-Host "[WARN] MongoDB is NOT reachable on 127.0.0.1:27017" -ForegroundColor Yellow
    }

    # Check .env key presence only (never prints secret values)
    $AiEnv = Get-EnvKeyNames (Join-Path $AiDir ".env")
    foreach ($Key in @("GOOGLE_API_KEY", "INTERNAL_API_KEY")) {
        if ($AiEnv[$Key]) {
            Write-Host "[OK] Ai-services/.env has $Key" -ForegroundColor Green
        } else {
            Write-Host "[FAIL] Ai-services/.env missing or empty: $Key" -ForegroundColor Red
            $Issues++
        }
    }

    $SrvEnv = Get-EnvKeyNames (Join-Path $ServerDir ".env")
    foreach ($Key in @("MONGO_URI", "AI_SERVICE_URL", "INTERNAL_API_KEY")) {
        if ($SrvEnv[$Key]) {
            Write-Host "[OK] server/.env has $Key" -ForegroundColor Green
        } else {
            Write-Host "[FAIL] server/.env missing or empty: $Key" -ForegroundColor Red
            $Issues++
        }
    }
    foreach ($Key in @("CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET")) {
        if (-not $SrvEnv[$Key]) {
            Write-Host "[WARN] server/.env missing $Key (set STORAGE_PROVIDER=local_disk for offline mode)" -ForegroundColor Yellow
        }
    }

    # Check port conflicts
    foreach ($Port in @(8000, 3000, 5173)) {
        if (Test-TcpPort -HostName "127.0.0.1" -Port $Port -TimeoutMs 400) {
            Write-Host "[WARN] Port $Port is already in use" -ForegroundColor Yellow
            $Issues++
        } else {
            Write-Host "[OK] Port $Port is available" -ForegroundColor Green
        }
    }

    Write-Host ""
    if ($Issues -gt 0) {
        Write-Host "Diagnostic check completed with $Issues issue(s)." -ForegroundColor Yellow
        exit 1
    }
    Write-Host "All ChatGun diagnostics passed!" -ForegroundColor Green
    exit 0
}

Write-Host ""
Write-Host "=== ChatGun Full-Stack Launcher ===" -ForegroundColor Cyan
Write-Host "Python (virtual) : $PythonExe"
Write-Host "Reload mode      : $(if ($NoReload) { 'OFF (-NoReload)' } else { 'ON' })"
if ($MongoUp) {
    Write-Host "MongoDB          : Reachable on 127.0.0.1:27017" -ForegroundColor Green
} else {
    Write-Host "MongoDB          : WARNING - 127.0.0.1:27017 is not reachable." -ForegroundColor Yellow
    Write-Host "                   Start local MongoDB if you use localhost MONGO_URI." -ForegroundColor Yellow
}
Write-Host "AI Service       : http://127.0.0.1:8000/docs  (MCP pool: 9 built-in servers)"
Write-Host "Express Gateway  : http://localhost:3000"
Write-Host "Frontend UI      : http://localhost:5173"
Write-Host ""

$BusyPorts = @()
foreach ($Port in @(8000, 3000, 5173)) {
    if (Test-TcpPort -HostName "127.0.0.1" -Port $Port -TimeoutMs 350) {
        $BusyPorts += $Port
    }
}
if ($BusyPorts.Count -gt 0) {
    Write-Host ("WARNING: Port(s) already in use: {0}. Stop existing ChatGun processes first or run .\start.ps1 -CheckOnly." -f ($BusyPorts -join ", ")) -ForegroundColor Yellow
}

if ($SeparateWindows) {
    $AiDirEsc = $AiDir.Replace("'", "''")
    $ServerDirEsc = $ServerDir.Replace("'", "''")
    $FrontendDirEsc = $FrontendDir.Replace("'", "''")
    $PythonEsc = $PythonExe.Replace("'", "''")
    $AiReloadFlag = if ($NoReload) { "" } else { " --reload" }
    $AiWindowCmd = "Set-Location -LiteralPath '$AiDirEsc'; `$env:PYTHONUNBUFFERED='1'; & '$PythonEsc' -m uvicorn main:app --host 127.0.0.1 --port 8000$AiReloadFlag"
    $ServerWindowCmd = "Set-Location -LiteralPath '$ServerDirEsc'; $ServerCmdText"
    $FrontendWindowCmd = "Set-Location -LiteralPath '$FrontendDirEsc'; npm run dev"

    Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoExit", "-Command", $AiWindowCmd) | Out-Null
    Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoExit", "-Command", $ServerWindowCmd) | Out-Null
    Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoExit", "-Command", $FrontendWindowCmd) | Out-Null

    Write-Host "Launched all 3 services in separate PowerShell windows." -ForegroundColor Green
    exit 0
}

$RunStamp = "{0}-{1}" -f (Get-Date -Format "yyyyMMdd-HHmmss-fff"), $PID
$LogDir = Join-Path $env:TEMP "chatgun-logs\run-$RunStamp"
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null

$env:PYTHONUNBUFFERED = "1"

$Services = @(
    @{
        Name = "AI"
        Color = "Magenta"
        WorkDir = $AiDir
        Exe = $PythonExe
        Args = $AiArgs
        OutLog = Join-Path $LogDir "ai.out.log"
        ErrLog = Join-Path $LogDir "ai.err.log"
    },
    @{
        Name = "SERVER"
        Color = "Yellow"
        WorkDir = $ServerDir
        Exe = $ServerExe
        Args = $ServerArgs
        OutLog = Join-Path $LogDir "server.out.log"
        ErrLog = Join-Path $LogDir "server.err.log"
    },
    @{
        Name = "WEB"
        Color = "Cyan"
        WorkDir = $FrontendDir
        Exe = $NpmCmd
        Args = @("run", "dev")
        OutLog = Join-Path $LogDir "web.out.log"
        ErrLog = Join-Path $LogDir "web.err.log"
    }
)

$Processes = @()
$Readers = @()

function Open-TailReader {
    param([string]$FilePath)
    $Stream = [System.IO.File]::Open(
        $FilePath,
        [System.IO.FileMode]::OpenOrCreate,
        [System.IO.FileAccess]::Read,
        [System.IO.FileShare]::ReadWrite
    )
    return New-Object System.IO.StreamReader($Stream)
}

try {
    foreach ($Svc in $Services) {
        if (Test-Path -LiteralPath $Svc.OutLog) {
            try { Remove-Item -LiteralPath $Svc.OutLog -Force } catch {}
        }
        if (Test-Path -LiteralPath $Svc.ErrLog) {
            try { Remove-Item -LiteralPath $Svc.ErrLog -Force } catch {}
        }

        $Proc = Start-Process `
            -FilePath $Svc.Exe `
            -ArgumentList $Svc.Args `
            -WorkingDirectory $Svc.WorkDir `
            -WindowStyle Hidden `
            -RedirectStandardOutput $Svc.OutLog `
            -RedirectStandardError $Svc.ErrLog `
            -PassThru

        $Processes += [PSCustomObject]@{ Name = $Svc.Name; Process = $Proc }
        $Readers += [PSCustomObject]@{
            Name = $Svc.Name
            Color = $Svc.Color
            Path = $Svc.OutLog
            IsErr = $false
            Reader = $null
        }
        $Readers += [PSCustomObject]@{
            Name = $Svc.Name
            Color = $Svc.Color
            Path = $Svc.ErrLog
            IsErr = $true
            Reader = $null
        }
    }

    Write-Host "All services started. Streaming logs below (press Ctrl+C to stop everything)..." -ForegroundColor Green
    Write-Host ""

    while ($true) {
        foreach ($Item in $Readers) {
            if ($null -eq $Item.Reader -and (Test-Path -LiteralPath $Item.Path)) {
                try {
                    $Item.Reader = Open-TailReader -FilePath $Item.Path
                } catch {}
            }
            if ($null -ne $Item.Reader) {
                while ($null -ne ($Line = $Item.Reader.ReadLine())) {
                    if ($Item.IsErr -and $Line -match "(?i)\b(error|traceback|exception|fatal|syntaxerror|typeerror|referenceerror)\b") {
                        Write-Host ("[{0}] {1}" -f $Item.Name, $Line) -ForegroundColor Red
                    } else {
                        Write-Host ("[{0}] {1}" -f $Item.Name, $Line) -ForegroundColor $Item.Color
                    }
                }
            }
        }

        $Exited = @($Processes | Where-Object { $_.Process.HasExited })
        if ($Exited.Count -gt 0) {
            # Drain final output lines written right before process exit
            Start-Sleep -Milliseconds 150
            foreach ($Item in $Readers) {
                if ($null -eq $Item.Reader -and (Test-Path -LiteralPath $Item.Path)) {
                    try { $Item.Reader = Open-TailReader -FilePath $Item.Path } catch {}
                }
                if ($null -ne $Item.Reader) {
                    while ($null -ne ($Line = $Item.Reader.ReadLine())) {
                        if ($Item.IsErr -and $Line -match "(?i)\b(error|traceback|exception|fatal|syntaxerror|typeerror|referenceerror)\b") {
                            Write-Host ("[{0}] {1}" -f $Item.Name, $Line) -ForegroundColor Red
                        } else {
                            Write-Host ("[{0}] {1}" -f $Item.Name, $Line) -ForegroundColor $Item.Color
                        }
                    }
                }
            }
            foreach ($Dead in $Exited) {
                Write-Host ("[{0}] exited with code {1}." -f $Dead.Name, $Dead.Process.ExitCode) -ForegroundColor Red
            }
            break
        }

        Start-Sleep -Milliseconds 250
    }
} finally {
    Write-Host ""
    Write-Host "Stopping ChatGun services..." -ForegroundColor Yellow

    foreach ($Item in $Readers) {
        if ($null -ne $Item.Reader) {
            try { $Item.Reader.Dispose() } catch {}
        }
    }

    foreach ($Entry in $Processes) {
        Stop-ProcessGracefully -Proc $Entry.Process -GraceMs 2000
    }

    Write-Host "All ChatGun services stopped." -ForegroundColor Green
}
