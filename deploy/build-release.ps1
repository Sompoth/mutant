param([string]$Revision = 'HEAD')
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)
$revisionId = git rev-parse --verify "$Revision^{commit}"
if ($LASTEXITCODE -ne 0 -or $revisionId -notmatch '^[a-f0-9]{40}$') { throw 'Expected a local Git commit.' }
$outputDir = Join-Path (Get-Location) ".tools/releases/$revisionId"
$contextDir = Join-Path (Get-Location) ".tools/build/$revisionId"
New-Item -ItemType Directory -Force -Path $outputDir, $contextDir | Out-Null
$sourceArchive = Join-Path $contextDir 'source.tar'
git archive -o $sourceArchive $revisionId
if ($LASTEXITCODE -ne 0) { throw 'Could not archive the selected commit.' }
$sourceDir = Join-Path $contextDir ('source-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $sourceDir | Out-Null
tar -xf $sourceArchive -C $sourceDir
if ($LASTEXITCODE -ne 0) { throw 'Could not extract the tracked source.' }
$images = @()
foreach ($target in 'server','edge') {
    $image = "mutant-io-${target}:$revisionId"
    docker build --platform linux/amd64 --target $target --label "org.opencontainers.image.revision=$revisionId" --tag $image $sourceDir
    if ($LASTEXITCODE -ne 0) { throw "Image build failed for $target." }
    $images += $image
}
docker image save --output (Join-Path $outputDir 'images.tar') @images
if ($LASTEXITCODE -ne 0) { throw 'Image export failed.' }
Copy-Item -LiteralPath (Join-Path $sourceDir 'compose.production.yaml') -Destination $outputDir
foreach ($name in 'activate.sh','backup.sh','production.env.example') {
    Copy-Item -LiteralPath (Join-Path $sourceDir "deploy/$name") -Destination $outputDir
}
$lines = foreach ($name in 'images.tar','compose.production.yaml','activate.sh','backup.sh','production.env.example') {
    (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $outputDir $name)).Hash.ToLowerInvariant() + '  ' + $name
}
[IO.File]::WriteAllText((Join-Path $outputDir 'SHA256SUMS'), (($lines -join "`n") + "`n"), [Text.UTF8Encoding]::new($false))
Write-Output "Release $revisionId prepared in $outputDir."
