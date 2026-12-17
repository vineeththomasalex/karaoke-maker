param(
    [Parameter(Mandatory = $true)][int]$RootProcessId,
    [Parameter(Mandatory = $true)][string]$OutputPath
)
$ErrorActionPreference = 'Stop'
$peak = 0L
$samples = 0
while (Get-Process -Id $RootProcessId -ErrorAction SilentlyContinue) {
    $tree = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId)
    $ids = [Collections.Generic.HashSet[int]]::new()
    [void]$ids.Add($RootProcessId)
    do {
        $added = $false
        foreach ($process in $tree) {
            if ($ids.Contains([int]$process.ParentProcessId)) {
                if ($ids.Add([int]$process.ProcessId)) { $added = $true }
            }
        }
    } while ($added)
    $workingSet = 0L
    foreach ($id in $ids) {
        $process = Get-Process -Id $id -ErrorAction SilentlyContinue
        if ($process) { $workingSet += $process.WorkingSet64 }
    }
    $peak = [Math]::Max($peak, $workingSet)
    $samples++
    Start-Sleep -Milliseconds 1000
}
[pscustomobject]@{
    observedPeakBrowserWorkingSetBytes = $peak
    samples = $samples
    measurement = 'Sampled sum of working sets for the owned Edge browser process tree; includes development/probe overhead.'
} | ConvertTo-Json | Set-Content -LiteralPath $OutputPath -Encoding utf8
