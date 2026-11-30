<#
.SYNOPSIS
    Pushes Active Directory logon/Kerberos/logoff IP-to-user mappings from a
    Windows Domain Controller Security Event Log to MikroTik Manager.

.DESCRIPTION
    Reads Windows Security Event IDs:
      - 4624 (Account Logon: interactive, network, unlock, RDP, cached)
      - 4768 (Kerberos TGT Request: reliable IP -> user mapping on AD domains)
      - 4634 / 4647 (Account Logoff)

    Persists a watermark file (last processed Event RecordId) so the script can
    be scheduled every 1-2 minutes via Windows Task Scheduler with minimal CPU
    and network overhead. No Domain Admin credentials are stored in MikroTik
    Manager; authentication uses a per-source bearer token (mtm_ad_...).

.EXAMPLE
    .\ad-identity-collector.ps1 -ManagerUrl "https://nms.example.com" -Token "mtm_ad_..."

.EXAMPLE
    .\ad-identity-collector.ps1 -ManagerUrl "https://nms.example.com" -Token "mtm_ad_..." -LookbackMinutes 60 -ResolveDisplayName
#>

[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^https?://')]
    [string]$ManagerUrl,

    [Parameter(Mandatory = $true)]
    [ValidatePattern('^mtm_ad_')]
    [string]$Token,

    [int]$LookbackMinutes = 15,

    [string]$StateFile = "$env:ProgramData\MikroTikManager\ad-identity-state.json",

    [int]$MaxBatchSize = 200,

    [switch]$ResolveDisplayName,

    [switch]$ResolveReverseDns,

    [switch]$SkipCertificateCheck
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$IgnoredAccounts = @(
    'SYSTEM', 'LOCAL SERVICE', 'NETWORK SERVICE',
    'ANONYMOUS LOGON', 'ANONYMOUS', 'GUEST', 'KRBTGT', 'IUSR'
)

$AllowedLogonTypes = @('2', '3', '7', '10', '11')

function Test-IgnoredAccount {
    param([string]$User)
    if ([string]::IsNullOrWhiteSpace($User)) { return $true }
    $u = $User.Trim()
    if ($u -eq '-' -or $u.EndsWith('$')) { return $true }
    $upper = $u.ToUpperInvariant()
    if ($IgnoredAccounts -contains $upper) { return $true }
    if ($upper.StartsWith('DWM-') -or $upper.StartsWith('UMFD-') -or $upper.StartsWith('IWAM_')) { return $true }
    return $false
}

function Normalize-EventIp {
    param([string]$Raw)
    if ([string]::IsNullOrWhiteSpace($Raw)) { return $null }
    $ip = $Raw.Trim()
    if ($ip -eq '-' -or $ip -eq '::1' -or $ip -eq '127.0.0.1' -or $ip -eq '0.0.0.0') { return $null }
    if ($ip -match '^::ffff:(\d+\.\d+\.\d+\.\d+)$') { $ip = $Matches[1] }
    $parsed = $null
    if (-not [Net.IPAddress]::TryParse($ip, [ref]$parsed)) { return $null }
    if ($ip.StartsWith('127.') -or $ip.StartsWith('169.254.') -or $ip.StartsWith('fe80:')) { return $null }
    return $ip
}

# Load watermark state (last RecordId processed)
$lastRecordId = [int64]0
if (Test-Path -LiteralPath $StateFile) {
    try {
        $state = Get-Content -LiteralPath $StateFile -Raw | ConvertFrom-Json
        if ($null -ne $state.lastRecordId) {
            $lastRecordId = [int64]$state.lastRecordId
        }
    } catch {
        Write-Warning "Could not read state file '$StateFile'; falling back to LookbackMinutes."
    }
}

$filterXml = if ($lastRecordId -gt 0) {
    @"
<QueryList>
  <Query Id="0" Path="Security">
    <Select Path="Security">
      *[System[(EventID=4624 or EventID=4768 or EventID=4634 or EventID=4647) and EventRecordID &gt; $lastRecordId]]
    </Select>
  </Query>
</QueryList>
"@
} else {
    $ms = [int64]$LookbackMinutes * 60 * 1000
    @"
<QueryList>
  <Query Id="0" Path="Security">
    <Select Path="Security">
      *[System[(EventID=4624 or EventID=4768 or EventID=4634 or EventID=4647) and TimeCreated[timediff(@SystemTime) &lt;= $ms]]]
    </Select>
  </Query>
</QueryList>
"@
}

$rawEvents = @()
try {
    $rawEvents = @(Get-WinEvent -FilterXml $filterXml -Oldest -ErrorAction Stop)
} catch [Exception] {
    if ($_.FullyQualifiedErrorId -match 'NoMatchingEventsFound') {
        Write-Verbose 'No new Security events found.'
        exit 0
    }
    throw
}

if ($rawEvents.Count -eq 0) {
    exit 0
}

$adModuleAvailable = $false
if ($ResolveDisplayName) {
    if (Get-Module -ListAvailable -Name ActiveDirectory) {
        Import-Module ActiveDirectory -ErrorAction SilentlyContinue
        $adModuleAvailable = $true
    }
}

$displayNameCache = @{}
$dnsHostCache = @{}
$logonIdToIp = @{}
$payloadEvents = New-Object System.Collections.Generic.List[object]
$maxRecordId = $lastRecordId

foreach ($evt in $rawEvents) {
    if ($evt.RecordId -gt $maxRecordId) {
        $maxRecordId = $evt.RecordId
    }

    $xml = [xml]$evt.ToXml()
    $data = @{}
    foreach ($node in $xml.Event.EventData.Data) {
        if ($node.Name) {
            $data[$node.Name] = [string]$node.'#text'
        }
    }

    $eventId = $evt.Id
    $ip = $null
    $user = $null
    $domain = $null
    $workstation = $null
    $action = 'logon'

    if ($eventId -eq 4624) {
        $logonType = $data['LogonType']
        if ($AllowedLogonTypes -notcontains $logonType) { continue }
        $user = $data['TargetUserName']
        $domain = $data['TargetDomainName']
        $ip = Normalize-EventIp -Raw $data['IpAddress']
        $workstation = $data['WorkstationName']
        $action = 'logon'
        if ($ip -and $data['TargetLogonId']) {
            $logonIdToIp[$data['TargetLogonId']] = $ip
        }
    } elseif ($eventId -eq 4768) {
        # Only successful Kerberos TGT requests (Status 0x0)
        if ($data['Status'] -and $data['Status'] -ne '0x0') { continue }
        $user = $data['TargetUserName']
        $domain = $data['TargetDomainName']
        $ip = Normalize-EventIp -Raw $data['IpAddress']
        $action = 'kerberos'
    } elseif ($eventId -eq 4634 -or $eventId -eq 4647) {
        $user = $data['TargetUserName']
        $domain = $data['TargetDomainName']
        $logonId = $data['TargetLogonId']
        if ($logonId -and $logonIdToIp.ContainsKey($logonId)) {
            $ip = $logonIdToIp[$logonId]
        }
        $action = 'logoff'
    }

    if (-not $ip) { continue }
    if (Test-IgnoredAccount -User $user) { continue }

    $displayName = $null
    if ($adModuleAvailable -and $action -ne 'logoff') {
        $cacheKey = $user.ToLowerInvariant()
        if (-not $displayNameCache.ContainsKey($cacheKey)) {
            try {
                $adUser = Get-ADUser -Identity $user -Properties DisplayName -ErrorAction Stop
                $displayNameCache[$cacheKey] = $adUser.DisplayName
            } catch {
                $displayNameCache[$cacheKey] = $null
            }
        }
        $displayName = $displayNameCache[$cacheKey]
    }

    if ([string]::IsNullOrWhiteSpace($workstation) -or $workstation -eq '-') {
        $workstation = $null
        if ($ResolveReverseDns -and $action -ne 'logoff') {
            if (-not $dnsHostCache.ContainsKey($ip)) {
                try {
                    $entry = [Net.Dns]::GetHostEntry($ip)
                    $dnsHostCache[$ip] = $entry.HostName
                } catch {
                    $dnsHostCache[$ip] = $null
                }
            }
            $workstation = $dnsHostCache[$ip]
        }
    }

    $item = [ordered]@{
        ip        = $ip
        username  = $user
        domain    = $domain
        action    = $action
        timestamp = $evt.TimeCreated.ToUniversalTime().ToString('o')
    }
    if ($displayName) { $item['display_name'] = $displayName }
    if ($workstation) { $item['hostname'] = $workstation }
    $payloadEvents.Add($item)
}

$endpoint = ($ManagerUrl.TrimEnd('/')) + '/api/ad-identities/ingest'
$headers = @{
    Authorization = "Bearer $Token"
}

if ($payloadEvents.Count -gt 0) {
    for ($offset = 0; $offset -lt $payloadEvents.Count; $offset += $MaxBatchSize) {
        $end = [Math]::Min($offset + $MaxBatchSize - 1, $payloadEvents.Count - 1)
        $slice = @($payloadEvents.GetRange($offset, $end - $offset + 1))
        $json = @{ events = $slice } | ConvertTo-Json -Depth 4 -Compress

        $irmParams = @{
            Method      = 'Post'
            Uri         = $endpoint
            Headers     = $headers
            ContentType = 'application/json; charset=utf-8'
            Body        = ([Text.Encoding]::UTF8.GetBytes($json))
            TimeoutSec  = 20
        }
        if ($SkipCertificateCheck -and $PSVersionTable.PSVersion.Major -ge 7) {
            $irmParams['SkipCertificateCheck'] = $true
        }

        $resp = Invoke-RestMethod @irmParams
        Write-Verbose ("Pushed batch ({0} events): applied={1}, logoffs={2}, ignored={3}, active_sessions={4}" -f `
            $slice.Count, $resp.applied, $resp.logoffs, $resp.ignored, $resp.active_sessions)
    }
}

# Persist updated watermark only after all batches succeeded
$stateDir = Split-Path -Parent $StateFile
if ($stateDir -and -not (Test-Path -LiteralPath $stateDir)) {
    New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
}
@{ lastRecordId = $maxRecordId; updatedAt = (Get-Date).ToUniversalTime().ToString('o') } |
    ConvertTo-Json |
    Set-Content -LiteralPath $StateFile -Encoding UTF8
