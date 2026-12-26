param([ValidateSet('apply','disable')][string]$Action = 'apply')
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Join-Path $PSScriptRoot '..\..')
function Invoke-TrialCompose {
    wsl.exe -d Ubuntu-24.04 -- docker compose -p food-wholesale-cn @args
    if ($LASTEXITCODE) { throw "food-wholesale-cn 操作失败。请检查本机试用站状态。" }
}
$source = '/home/frappe/frappe-bench/apps/food_wholesale_cn/food_wholesale_cn/public'
$target = '/home/frappe/frappe-bench/assets/food_wholesale_cn'
foreach ($service in 'backend','frontend') {
    Invoke-TrialCompose exec -T $service test -f "$source/desk.css"
    wsl.exe -d Ubuntu-24.04 -- docker compose -p food-wholesale-cn exec -T $service test -L $target
    if ($LASTEXITCODE -eq 0) {
        $existing = Invoke-TrialCompose exec -T $service readlink -f $target
        if ($existing -ne $source) { throw "资产目录已指向另一位置，保留原配置并停止。" }
    } else {
        Invoke-TrialCompose exec -T $service ln -sT $source $target
    }
}
Invoke-TrialCompose exec -T backend bench --site food.localhost execute "food_wholesale_cn.desk_cn.$Action"
Invoke-TrialCompose exec -T backend bench --site food.localhost clear-cache
Invoke-TrialCompose restart backend
for ($i=0; $i -lt 35; $i++) {
    try {
        $reply = Invoke-RestMethod -TimeoutSec 4 -Uri 'http://127.0.0.1:18169/api/method/ping'
        if ($reply.message -eq 'pong') { break }
    } catch {}
    Start-Sleep -Seconds 1
}
if ($i -eq 35) { throw "站点没有就绪，请检查本项目 backend。" }
foreach ($asset in Get-ChildItem -File -LiteralPath "$PSScriptRoot\food_wholesale_cn\public") {
    $uri = "http://127.0.0.1:18169/assets/food_wholesale_cn/$($asset.Name)"
    $r = Invoke-WebRequest -UseBasicParsing -Uri $uri -TimeoutSec 6
    if ($r.StatusCode -ne 200 -or $r.RawContentLength -ne $asset.Length) { throw "资源检查失败 $uri" }
    Write-Host "$($asset.Name) HTTP 200 ($($asset.Length))"
}
Write-Host "操作完成 $Action，刷新 http://127.0.0.1:18169/desk"
