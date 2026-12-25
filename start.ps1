param(
    [switch]$SeparateWindows
)

$ErrorActionPreference = "Stop"

$Root = $PSScriptRoot
$AiDir = Join-Path $Root "Backend\Ai-services"
$ServerDir = Join-Path $Root "Backend\server"
$FrontendDir = Join-Path $Root "Frontend"
$ToolsMcp = Join-Path $Root "Backend\mcp-server\server.py"
$MongoMcp = Join-Path $Root "Backend\mongodb-mcp-server\server.py"

$RequiredPaths = @(
    (Join-Path $AiDir "main.py"),
    $ToolsMcp,
    $MongoMcp,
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
        [int]$TimeoutMs = 1500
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

$LocalNodemon = Join-Path $ServerDir "node_modules\.bin\nodemon.cmd"
$GlobalNodemon = Get-Command nodemon -ErrorAction SilentlyContinue
$UseNodemon = (Test-Path -LiteralPath $LocalNodemon) -or ($null -ne $GlobalNodemon)

if ($UseNodemon) {
    $ServerExe = $NpmCmd
    $ServerArgs = @("run", "dev")
    $ServerCmdText = "npm run dev"
} elseif ($NodeCmd) {
    $ServerExe = $NodeCmd
    $ServerArgs = @("server.js")
    $ServerCmdText = "node server.js"
} else {
    Write-Error "Could not locate node in PATH."
    exit 1
}

$MongoUp = Test-TcpPort -HostName "127.0.0.1" -Port 27017
Write-Host ""
Write-Host "=== ChatGun Full-Stack Launcher ===" -ForegroundColor Cyan
Write-Host "Python (virtual) : $PythonExe"
if ($MongoUp) {
    Write-Host "MongoDB          : Reachable on 127.0.0.1:27017" -ForegroundColor Green
} else {
    Write-Host "MongoDB          : WARNING - 127.0.0.1:27017 is not reachable." -ForegroundColor Yellow
    Write-Host "                   Start local MongoDB if you use localhost MONGO_URI." -ForegroundColor Yellow
}
Write-Host "AI Service       : http://127.0.0.1:8000/docs  (spawns Tools & MongoDB MCP via stdio)"
Write-Host "Express Gateway  : http://localhost:3000"
Write-Host "Frontend UI      : http://localhost:5173"
Write-Host ""

if ($SeparateWindows) {
    $AiWindowCmd = "Set-Location -LiteralPath '$AiDir'; `$env:PYTHONUNBUFFERED='1'; & '$PythonExe' -m uvicorn main:app --host 127.0.0.1 --port 8000 --reload"
    $ServerWindowCmd = "Set-Location -LiteralPath '$ServerDir'; $ServerCmdText"
    $FrontendWindowCmd = "Set-Location -LiteralPath '$FrontendDir'; npm run dev"

    Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoExit", "-Command", $AiWindowCmd) | Out-Null
    Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoExit", "-Command", $ServerWindowCmd) | Out-Null
    Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoExit", "-Command", $FrontendWindowCmd) | Out-Null

    Write-Host "Launched all 3 services in separate PowerShell windows." -ForegroundColor Green
    exit 0
}

$LogDir = Join-Path $env:TEMP "chatgun-logs"
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null

$env:PYTHONUNBUFFERED = "1"

$Services = @(
    @{
        Name = "AI"
        Color = "Magenta"
        WorkDir = $AiDir
        Exe = $PythonExe
        Args = @("-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", "8000", "--reload")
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
        if (Test-Path -LiteralPath $Svc.OutLog) { Remove-Item -LiteralPath $Svc.OutLog -Force }
        if (Test-Path -LiteralPath $Svc.ErrLog) { Remove-Item -LiteralPath $Svc.ErrLog -Force }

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
        try {
            if (-not $Entry.Process.HasExited) {
                & taskkill.exe /PID $Entry.Process.Id /T /F 2>$null | Out-Null
            }
        } catch {}
    }

    Write-Host "All ChatGun services stopped." -ForegroundColor Green
}
