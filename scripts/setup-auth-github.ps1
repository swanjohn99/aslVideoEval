# Run on Windows PowerShell 5.1+ or PowerShell 7:
#   gh auth login
#   .\scripts\setup-auth-github.ps1
# Only GitHub is configured here; create the Microsoft OAuth app, SES identity,
# and SES IAM sending credentials in their respective consoles beforehand.
$ErrorActionPreference = 'Stop'
$repo = 'swanjohn99/aslVideoEval'
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw 'Install GitHub CLI (gh) first.' }
gh auth status 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Run gh auth login first.' }

function Secret([string]$name,[string]$environment) {
  $s = Read-Host "$environment / $name (leave empty to skip)" -AsSecureString
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try {
    $value = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    if ([string]::IsNullOrWhiteSpace($value)) { return }
    $value | gh secret set $name --repo $repo --env $environment
    if ($LASTEXITCODE -ne 0) { throw "Failed to save secret $name in $environment" }
  }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}
function Variable([string]$name,[string]$environment,[string]$default) {
  $answer = Read-Host "$environment / $name [$default]"
  $value = if ([string]::IsNullOrWhiteSpace($answer)) { $default } else { $answer.Trim() }
  if ([string]::IsNullOrWhiteSpace($value)) { return }
  gh variable set $name --repo $repo --env $environment --body $value
  if ($LASTEXITCODE -ne 0) { throw "Failed to save variable $name in $environment" }
}
foreach ($environment in @('staging','production')) {
  Write-Host "Configure $environment (press Enter on an empty secret to skip)."
  $origin = if ($environment -eq 'staging') {
    'https://clipresponse-staging.michelle-boruah.workers.dev'
  } else { 'https://lms.visiblyed.com' }
  Variable 'CLIPRESPONSE_APP_ORIGIN' $environment $origin
  Variable 'MICROSOFT_CLIENT_ID' $environment ''
  Variable 'MICROSOFT_TENANT_ID' $environment 'organizations'
  Variable 'AWS_SES_REGION' $environment 'us-east-1'
  Variable 'SES_FROM_EMAIL' $environment ''
  Secret 'MICROSOFT_CLIENT_SECRET' $environment
  Secret 'AWS_ACCESS_KEY_ID' $environment
  Secret 'AWS_SECRET_ACCESS_KEY' $environment
}
Write-Host 'Saved GitHub environment settings. Review with:'
Write-Host "gh variable list --repo $repo --env staging"
Write-Host "gh secret list --repo $repo --env staging"
Write-Host 'Repeat the list commands for production; secret values are never displayed.'
