param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('protect', 'unprotect')]
  [string]$Action
)

# DPAPI helper: reads base64 from stdin, writes base64 to stdout.
# No secret is ever passed on the command line.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security

$inputText = [Console]::In.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($inputText)) { throw 'empty input' }
$bytes = [Convert]::FromBase64String($inputText.Trim())

if ($Action -eq 'protect') {
  $out = [System.Security.Cryptography.ProtectedData]::Protect(
    $bytes,
    $null,
    [System.Security.Cryptography.DataProtectionScope]::CurrentUser
  )
} else {
  $out = [System.Security.Cryptography.ProtectedData]::Unprotect(
    $bytes,
    $null,
    [System.Security.Cryptography.DataProtectionScope]::CurrentUser
  )
}

[Console]::Out.Write([Convert]::ToBase64String($out))
