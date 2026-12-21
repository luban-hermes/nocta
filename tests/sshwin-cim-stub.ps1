$global:k=0
function Get-CimInstance { param([string]$ClassName,[string]$Filter)
  $global:k++
  switch ($ClassName) {
    'Win32_PerfRawData_Tcpip_NetworkInterface' { @([pscustomobject]@{Name='Intel[R] Ethernet';BytesReceivedPersec=[uint64](1000*$global:k);BytesSentPersec=[uint64](10*$global:k)},[pscustomobject]@{Name='isatap.{x}';BytesReceivedPersec=[uint64]99999;BytesSentPersec=[uint64]9999}) }
    'Win32_PerfRawData_PerfOS_Processor' { if($Filter -ne "Name='_Total'"){throw "bad filter"}; [pscustomobject]@{Name='_Total';PercentProcessorTime=[uint64](9000000*$global:k);Timestamp_Sys100NS=[uint64](10000000*$global:k)} }
    'Win32_Processor' { [pscustomobject]@{LoadPercentage=33} }
    'Win32_OperatingSystem' { [pscustomobject]@{Caption='Microsoft Windows 11 专业版';Version='10.0.22631';TotalVisibleMemorySize=[uint64]16000000;FreePhysicalMemory=[uint64]4000000;LastBootUpTime=(Get-Date).AddHours(-5)} }
    'Win32_LogicalDisk' { if($Filter -ne "DeviceID='C:'"){throw "bad disk filter $Filter"}; [pscustomobject]@{Size=[uint64]500000000000;FreeSpace=[uint64]125000000000} }
  }
}
$env:SystemDrive='C:'; $env:COMPUTERNAME='DESK-1'
function Start-Sleep { }
