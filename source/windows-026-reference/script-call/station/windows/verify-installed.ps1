param(
    [Parameter(Mandatory)][string]$FirstInstaller,
    [Parameter(Mandatory)][string]$UpgradeInstaller,
    [string]$EvidenceDirectory,
    [switch]$Full
)

$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '../..')
$first = Get-Item -LiteralPath $FirstInstaller
$upgrade = Get-Item -LiteralPath $UpgradeInstaller
$pattern = '^Production-Station-QA-Windows-(\d+\.\d+\.\d+)-x64-Setup\.exe$'
if ($first.Name -notmatch $pattern) { throw 'Use a Production Station QA installer.' }
$firstVersion = $Matches[1]
if ($upgrade.Name -notmatch $pattern) { throw 'Use a Production Station QA upgrade installer.' }
$upgradeVersion = $Matches[1]
if ([version]$upgradeVersion -le [version]$firstVersion) { throw 'The QA upgrade must have a newer version.' }

$registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
if (Get-ItemProperty $registry -ErrorAction SilentlyContinue | Where-Object DisplayName -EQ 'Production Station QA') {
    throw 'Use a clean test user or remove the pre-existing Production Station QA installation before running this check.'
}

$id = [guid]::NewGuid().ToString()
if (!$EvidenceDirectory) { $EvidenceDirectory = Join-Path (Resolve-Path '..') "evidence\windows-installed-$id" }
$evidence = (New-Item -ItemType Directory -Force -Path $EvidenceDirectory).FullName
$install = Join-Path $env:LOCALAPPDATA "Production Station QA Tests\$id\Production Station QA"
$exe = Join-Path $install 'Production Station QA.exe'
$env:STATION_VERIFY_EXECUTABLE = $exe
$profileRoot = Join-Path $evidence 'profiles'
$env:STATION_VERIFY_PARITY_EVIDENCE = Join-Path $evidence 'parity'
$ErrorActionPreference = 'Stop'

function Install-StationQA($file) {
    $result = Start-Process -WindowStyle Hidden -FilePath $file.FullName -ArgumentList "/S /D=$install" -Wait -PassThru
    if ($result.ExitCode -ne 0 -or !(Test-Path -LiteralPath $exe)) { throw "Installation failed for $($file.Name) ($($result.ExitCode))." }
}

function Invoke-StationTest($name) {
    $env:STATION_VERIFY_PROFILE_ROOT = Join-Path $profileRoot $name
    & node "station/verify-$name.cjs" 2>&1 | Tee-Object -FilePath (Join-Path $evidence "$name-$($env:STATION_VERIFY_VERSION).log")
    if ($LASTEXITCODE -ne 0) { throw "Packaged check failed for $name." }
}

Get-FileHash -Algorithm SHA256 $first.FullName,$upgrade.FullName | Format-Table -AutoSize | Out-File (Join-Path $evidence 'installers.txt')
try {
    $env:STATION_VERIFY_VERSION = $firstVersion
    Install-StationQA $first
    $runtime = Join-Path $install 'resources\desk\python\python.exe'
    if (!(Test-Path -LiteralPath $runtime)) { throw 'The installed offline Python runtime is missing.' }
    # Local checks can run with networking unavailable. The two external lookup checks run separately.
    if ($Full) {
        foreach ($name in @('bundle','scene-format','breakdown-selection','shot-associations','schedule-placement','department-instructions','availability','time-entry','production-info','register-search','roster-search')) {
            Invoke-StationTest $name
        }
    }
    Invoke-StationTest 'cross-platform'

    $env:STATION_VERIFY_PROFILE = Join-Path (Join-Path $profileRoot 'cross-platform') "Production Station QA $firstVersion"
    $env:STATION_VERIFY_VERSION = $upgradeVersion
    $env:STATION_VERIFY_UPGRADE = '1'
    Install-StationQA $upgrade
    Invoke-StationTest 'cross-platform'
} finally {
    $uninstaller = Join-Path $install 'Uninstall Production Station QA.exe'
    if (Test-Path -LiteralPath $uninstaller) {
        $result = Start-Process -WindowStyle Hidden -FilePath $uninstaller -ArgumentList '/S' -Wait -PassThru
        if ($result.ExitCode -ne 0) { Write-Warning "QA uninstall returned $($result.ExitCode)." }
    }
}
