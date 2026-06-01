param(
    [string]$Version = "",
    [string]$Bundles = "nsis",
    [switch]$SkipTests
)

$ErrorActionPreference = "Stop"

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$TauriDir = Join-Path $RepoRoot "src-tauri"
$ResourceDir = Join-Path $TauriDir "resources"
$ProxyReleasePath = Join-Path $TauriDir "target\release\octolink-mcp-proxy.exe"
$BundledProxyPath = Join-Path $ResourceDir "octolink-mcp-proxy.exe"

function Invoke-Step {
    param(
        [string]$Title,
        [scriptblock]$Script
    )

    Write-Host ""
    Write-Host "==> $Title" -ForegroundColor Cyan
    $global:LASTEXITCODE = 0
    & $Script
    if ($global:LASTEXITCODE -ne 0) {
        throw "Step failed: $Title (exit code $global:LASTEXITCODE)"
    }
}

function Write-Utf8NoBom {
    param(
        [string]$Path,
        [string]$Content
    )

    $encoding = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $Content, $encoding)
}

function Update-JsonVersion {
    param(
        [string]$Path,
        [string]$NewVersion
    )

    $json = Get-Content $Path -Raw | ConvertFrom-Json
    $json.version = $NewVersion
    $content = ($json | ConvertTo-Json -Depth 20) + [Environment]::NewLine
    Write-Utf8NoBom $Path $content
}

function Update-CargoVersion {
    param(
        [string]$Path,
        [string]$NewVersion
    )

    $content = Get-Content $Path -Raw
    $updated = [regex]::Replace(
        $content,
        '(?m)^(version\s*=\s*)"[0-9A-Za-z\.\-\+]+"',
        ('$1"' + $NewVersion + '"'),
        1
    )
    Write-Utf8NoBom $Path $updated
}

Push-Location $RepoRoot
try {
    if ($Version) {
        Invoke-Step "Update version to $Version" {
            Update-JsonVersion (Join-Path $RepoRoot "package.json") $Version
            Update-JsonVersion (Join-Path $TauriDir "tauri.conf.json") $Version
            Update-CargoVersion (Join-Path $TauriDir "Cargo.toml") $Version
        }
    }

    Invoke-Step "Install frontend dependencies" {
        pnpm install
    }

    # Ensure the resource placeholder exists — Tauri's build script validates
    # bundle.resources at compile time, so cargo build/check fails without it.
    Invoke-Step "Ensure proxy resource placeholder" {
        New-Item -ItemType Directory -Force -Path $ResourceDir | Out-Null
        if (-not (Test-Path $BundledProxyPath)) {
            # Create a tiny placeholder so Tauri's build script passes validation.
            # The real binary will overwrite this below.
            [System.IO.File]::WriteAllBytes($BundledProxyPath, [byte[]]@())
        }
    }

    # Build proxy first — Tauri's build script validates that bundle.resources
    # exist, so cargo check / pnpm tauri build would fail without the binary.
    Invoke-Step "Build release MCP proxy" {
        Push-Location $TauriDir
        try {
            cargo build --release --bin octolink-mcp-proxy
        } finally {
            Pop-Location
        }
    }

    Invoke-Step "Prepare bundled MCP proxy resource" {
        Copy-Item -LiteralPath $ProxyReleasePath -Destination $BundledProxyPath -Force
        Write-Host "Bundled proxy: $BundledProxyPath"
    }

    if (-not $SkipTests) {
        Invoke-Step "Typecheck and build frontend" {
            pnpm build
        }

        Invoke-Step "Rust check" {
            Push-Location $TauriDir
            try {
                cargo check
            } finally {
                Pop-Location
            }
        }
    }

    Invoke-Step "Build Tauri installer" {
        pnpm tauri build -- --bundles $Bundles
    }

    Invoke-Step "Release artifacts" {
        $bundleDir = Join-Path $TauriDir "target\release\bundle"
        if (Test-Path $bundleDir) {
            Get-ChildItem $bundleDir -Recurse -File |
                Where-Object { $_.Extension -in ".exe", ".msi", ".zip" } |
                Select-Object FullName, Length |
                Format-Table -AutoSize
        } else {
            Write-Host "Bundle directory not found: $bundleDir" -ForegroundColor Yellow
        }
        Write-Host ""
        Write-Host "Installed users only need the OctoLink installer." -ForegroundColor Green
        Write-Host "The MCP proxy is bundled as an app resource and used automatically by Agent Bridge."
    }
} finally {
    Pop-Location
}
