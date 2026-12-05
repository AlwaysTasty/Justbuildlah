$ErrorActionPreference = 'Stop'

$envPath = Join-Path $PSScriptRoot '.env'
if (-not (Test-Path $envPath)) {
  throw "Missing .env file at $envPath"
}

$allowedKeys = @('PLANNER_MODEL', 'WORKER_MODEL', 'VERIFIER_MODEL', 'GRADER_MODEL')
$models = @{}

foreach ($line in Get-Content -Path $envPath) {
  $trimmed = $line.Trim()
  if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
  $parts = $trimmed -split '=', 2
  if ($parts.Length -ne 2) { continue }
  $key = $parts[0].Trim()
  if ($allowedKeys -contains $key) {
    $val = $parts[1].Trim().Trim('"').Trim("'")
    if ($val) {
      $models[$key] = $val
    }
  }
}

foreach ($key in $allowedKeys) {
  if (-not $models.ContainsKey($key)) {
    throw "Missing required model key '$key' in .env"
  }
}

$gcloudCmd = Get-Command gcloud -ErrorAction SilentlyContinue
if ($gcloudCmd) {
  $gcloud = $gcloudCmd.Source
} else {
  $fallback = Join-Path $env:LOCALAPPDATA 'Google\Cloud SDK\google-cloud-sdk\bin\gcloud.cmd'
  if (-not (Test-Path $fallback)) {
    throw "gcloud CLI not found on PATH or at $fallback"
  }
  $gcloud = $fallback
}

$decisionsEnabled = 'true'
foreach ($line in Get-Content -Path $envPath) {
  $trimmed = $line.Trim()
  if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
  $parts = $trimmed -split '=', 2
  if ($parts.Length -ne 2) { continue }
  $key = $parts[0].Trim()
  if ($key -eq 'DECISIONS_ENABLED') {
    $val = $parts[1].Trim().Trim('"').Trim("'")
    if ($val) {
      $decisionsEnabled = $val
    }
  }
}

$envVars = "PLANNER_MODEL=$($models['PLANNER_MODEL']),WORKER_MODEL=$($models['WORKER_MODEL']),VERIFIER_MODEL=$($models['VERIFIER_MODEL']),GRADER_MODEL=$($models['GRADER_MODEL']),WORKER_RUNTIME=direct,DECISIONS_ENABLED=$decisionsEnabled,FIREBASE_PROJECT_ID=brief-a0a78"

& $gcloud run deploy brief `
  --source . `
  --region asia-southeast1 `
  --allow-unauthenticated `
  --min-instances 1 `
  --timeout 3600 `
  --no-cpu-throttling `
  --set-secrets GEMINI_API_KEY=gemini-key:latest `
  --set-env-vars "$envVars"

if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}
