param([switch]$Open, [switch]$Desk)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$url = if ($Desk) { 'http://127.0.0.1:18169/desk/commerce-hub' } else { 'http://127.0.0.1:18169/store' }
if (!(Test-Path -LiteralPath '.env')) { throw '缺少本项目的 .env。请查看 README.md 中的首次安装和启动说明。' }
function Invoke-FoodDocker {
    & wsl.exe -d Ubuntu-24.04 -- docker @args
    if ($LASTEXITCODE) { throw '请检查 Ubuntu-24.04 中的 Docker 和 food-wholesale-cn 服务。' }
}
# Only start existing containers. Never invoke init or recreate volumes.
$services = 'db','redis-cache','redis-queue','backend','worker','scheduler','websocket','frontend'
$containers = @{}
foreach ($name in $services) {
    $id = Invoke-FoodDocker compose -p food-wholesale-cn ps -a -q $name
    if (!$id -or $id -is [array]) { throw "找不到唯一的 food-wholesale-cn 服务 $name，已停止。" }
    $containers[$name] = $id
}
foreach ($name in $services) {
    $id = $containers[$name]
    if ((Invoke-FoodDocker inspect --format '{{.State.Running}}' $id) -ne 'true') {
        Invoke-FoodDocker start $id | Out-Null
    }
    if ($name -eq 'db') {
        for ($i=0; $i -lt 60; $i++) {
            if ((Invoke-FoodDocker inspect --format '{{.State.Health.Status}}' $id) -eq 'healthy') { break }
            Start-Sleep -Seconds 2
        }
        if ($i -eq 60) { throw '体验库尚未就绪，请稍后重试。' }
    }
}
for ($i=0; $i -lt 45; $i++) {
    try {
        $ping = Invoke-RestMethod 'http://127.0.0.1:18169/api/method/ping' -TimeoutSec 4
        if ($ping.message -eq 'pong' -and (Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200) {
            Write-Host "食品批发商贸版已就绪 $url"
            if ($Open) { Start-Process $url }
            return
        }
    } catch { }
    Start-Sleep -Seconds 2
}
throw '试用站未就绪，请检查 food-wholesale-cn 的 frontend 和 backend 服务。'
