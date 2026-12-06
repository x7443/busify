# Packs src/ into dist/<app id>.tgz: a folder named after the app id, holding appmeta/, scripts/ and animations/.
# Needs only Node (for the syntax check) and the tar that ships with Windows. It never contacts the bar.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content (Join-Path $root 'src/appmeta/manifest.json') -Raw | ConvertFrom-Json
$id = $manifest.id

node --check (Join-Path $root 'src/scripts/main.js')
if ($LASTEXITCODE -ne 0) { throw 'main.js has a syntax error' }
foreach ($j in 'manifest.json', 'settings.json') {
  Get-Content (Join-Path $root "src/appmeta/$j") -Raw | ConvertFrom-Json | Out-Null
}

$dist = Join-Path $root 'dist'
$stage = Join-Path $dist 'stage'
if (Test-Path $dist) { Remove-Item $dist -Recurse -Force }
New-Item -ItemType Directory -Path (Join-Path $stage $id) | Out-Null
Copy-Item (Join-Path $root 'src/appmeta') (Join-Path $stage "$id/appmeta") -Recurse
Copy-Item (Join-Path $root 'src/scripts') (Join-Path $stage "$id/scripts") -Recurse
Copy-Item (Join-Path $root 'src/animations') (Join-Path $stage "$id/animations") -Recurse

$tgz = Join-Path $dist "$id.tgz"
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'   # Windows' own tar: a GNU tar earlier on PATH (Git) cannot read C: paths
& $tar -czf $tgz -C $stage $id
if ($LASTEXITCODE -ne 0) { throw 'tar failed' }
Remove-Item $stage -Recurse -Force

Write-Host "Built $tgz ($((Get-Item $tgz).Length) bytes), version $($manifest.version)"
& $tar -tzf $tgz
