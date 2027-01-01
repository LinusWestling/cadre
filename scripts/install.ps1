# Installs the latest Cadre release on Windows. In PowerShell:
#
#   irm https://github.com/LinusWestling/cadre/releases/latest/download/install.ps1 | iex
#
# The beta, which installs beside it as an app of its own:
#
#   irm https://github.com/LinusWestling/cadre/releases/download/beta-feed/install.ps1 | iex
#
# Why a script: the installer is not code-signed yet. A web browser marks every file it saves as
# "from the internet", and Windows SmartScreen stops an unsigned installer that carries that mark
# ("Windows protected your PC"). A file fetched by PowerShell carries no such mark, so the same
# installer starts normally.
#
# What it does, in order:
#   1. asks GitHub which release is the latest (public API: no account, no token)
#   2. downloads that release's installer and its SHA-256 checksum into a new temporary folder
#   3. compares the installer with the checksum and stops if they differ
#   4. starts the installer: the normal setup wizard, which installs for your user only
#   5. removes the temporary folder when the wizard closes
#
# What it never does: change the execution policy, Defender, SmartScreen or any other setting, ask for
# administrator rights, or get around a rule your organisation has set. On a computer that only allows
# signed apps (Smart App Control, AppLocker, WDAC) Windows still refuses the installer, and this script
# stops there.
#
# The checksum shows the download arrived complete and unchanged. It is published next to the
# installer, so it is not a signature: it does not prove who built the file.
#
# Everything is inside one function that is called on the last line, so a download of this script that
# was cut short runs nothing.

function Install-Cadre {
    $ErrorActionPreference = 'Stop'
    # Windows PowerShell draws a progress bar that makes large downloads many times slower.
    $ProgressPreference = 'SilentlyContinue'

    $app = 'Cadre'
    $repo = 'LinusWestling/cadre'
    # The release workflow writes 'beta' here in the copy it publishes with a beta.
    $channel = 'stable'
    $file = "$app-Setup"
    if ($channel -eq 'beta') { $file = "$app-Beta-Setup" }

    if ($env:OS -ne 'Windows_NT') { throw "This script installs $app on Windows only." }

    # One installer exists: x64. Windows 11 on ARM runs it with its built-in x64 emulation.
    $arch = $env:PROCESSOR_ARCHITEW6432
    if (-not $arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
    if ($arch -ne 'AMD64' -and $arch -ne 'ARM64') {
        throw "$app needs 64-bit Windows. This computer reports $arch."
    }

    # GitHub needs TLS 1.2 or newer; an old Windows PowerShell may not offer it by default. This adds
    # TLS 1.2 to what this PowerShell window offers, removes nothing, and is put back at the end.
    # (0 means "let Windows choose", which already includes it.)
    $tlsBefore = [Net.ServicePointManager]::SecurityProtocol
    if ([int]$tlsBefore -ne 0) {
        [Net.ServicePointManager]::SecurityProtocol = $tlsBefore -bor [Net.SecurityProtocolType]::Tls12
    }

    $dir = $null
    try {
        Write-Host "Looking up the latest $app release..."
        try {
            if ($channel -eq 'beta') {
                $releases = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases?per_page=60" -Headers @{ Accept = 'application/vnd.github+json' }
                $release = $releases | Where-Object { $_.tag_name -match '^v\d+\.\d+\.\d+-beta\.\d+$' } |
                    Sort-Object { [version]($_.tag_name.Substring(1) -replace '-beta', '') } | Select-Object -Last 1
                if (-not $release) { throw 'There is no beta right now.' }
            }
            else {
                $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -Headers @{ Accept = 'application/vnd.github+json' }
            }
        }
        catch {
            throw "Could not ask GitHub for the latest release: $($_.Exception.Message) Check the connection and try again. Nothing was downloaded."
        }

        $installers = @($release.assets | Where-Object { $_.name -like "$file-*.exe" })
        if ($installers.Count -ne 1) {
            throw "Release $($release.tag_name) does not have exactly one Windows installer ($file-x.y.z.exe). Nothing was downloaded."
        }
        $installer = $installers[0]
        $checksum = $release.assets | Where-Object { $_.name -eq "$($installer.name).sha256" } | Select-Object -First 1
        if (-not $checksum) {
            throw "Release $($release.tag_name) has no checksum for its installer, so the download could not be checked. Nothing was downloaded."
        }

        # Only plain file names, and only files of this project's own releases.
        $from = "https://github.com/$repo/releases/download/"
        foreach ($asset in @($installer, $checksum)) {
            if ($asset.name -notmatch '^[A-Za-z0-9._-]+$' -or -not ([string]$asset.browser_download_url).StartsWith($from, [StringComparison]::OrdinalIgnoreCase)) {
                throw "Unexpected file in release $($release.tag_name): $($asset.name). Nothing was downloaded."
            }
        }

        $dir = Join-Path ([IO.Path]::GetTempPath()) ("$app-install-" + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $dir | Out-Null
        $exe = Join-Path $dir $installer.name
        $sha = "$exe.sha256"

        Write-Host "Downloading $($installer.name) ($([math]::Round($installer.size / 1MB)) MB)..."
        Invoke-WebRequest -Uri $installer.browser_download_url -OutFile $exe -UseBasicParsing
        Invoke-WebRequest -Uri $checksum.browser_download_url -OutFile $sha -UseBasicParsing

        Write-Host 'Checking the download (SHA-256)...'
        $expected = ((Get-Content -LiteralPath $sha -Raw).Trim() -split '\s+')[0].ToLower()
        $actual = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLower()
        if ($expected -notmatch '^[0-9a-f]{64}$') {
            throw 'The checksum file of this release is not a SHA-256 checksum. The installer was not started.'
        }
        if ($actual -ne $expected) {
            throw "The download does not match its checksum (expected $expected, got $actual). The installer was not started. Try again."
        }
        Write-Host "OK: $actual"

        Write-Host "Starting the $app installer. Follow its window; this prompt waits until it closes."
        try {
            $setup = Start-Process -FilePath $exe -PassThru
        }
        catch {
            throw "Windows did not start the installer: $($_.Exception.Message) If this computer is managed by an organisation, its rules may only allow signed apps. This script does not get around that."
        }
        $setup.WaitForExit()
        if ($setup.ExitCode -eq 0) {
            Write-Host "$app $($release.tag_name) is installed. Find it in the Start menu."
        }
        else {
            Write-Host "The installer closed without finishing (code $($setup.ExitCode)). Run this again to retry."
        }
    }
    finally {
        if ($dir) { Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue }
        [Net.ServicePointManager]::SecurityProtocol = $tlsBefore
    }
}

Install-Cadre
