# 食品批发商贸版

面向食品批发门店的中文进销存，支持整箱与拆零开单、批次效期、采购入库、往来结算和预约自提。商贸工作台运行在 ERPNext v16 的原生 Desk 中，使用原生单据、总账和库存流水。业务扩展位于 [food_wholesale_cn](apps/food_wholesale_cn)，ERPNext 由官方镜像提供。

## 项目边界

| 项目 | 商贸版 |
| --- | --- |
| 源码仓库 | `food-wholesale-cn` |
| 底座 | `frappe/erpnext:v16.64.1` |
| Docker Compose 项目 | `food-wholesale-cn`，独立数据库和站点卷 |
| 站点 | 容器内 `food.localhost`，仅绑定本机 `127.0.0.1:18169` |
| 工作台 | [经营概览](http://127.0.0.1:18169/desk/commerce-hub) |
| 店员 | [门店开单](http://127.0.0.1:18169/store) |
| 小程序 | [游客预览](miniprogram/README.md)，默认离线 |

本仓库只提供源码、安装配置和虚构样例的生成逻辑。没有随附原试用站数据库、业务流水、登录信息、验收截图或官方源码。项目名、卷和端口均与原试用站分开。若同机还开着其他使用 127.0.0.1 的 Frappe 站点，建议使用独立浏览器配置文件，避免不同端口间共用登录 Cookie。

## 功能入口

- 店长工作台提供销售、实收、未结清应收、待接单和临期提醒。过期库存留在预警里，并从可售量中排除。
- 销售与采购支持箱零混录、扫码、批量选货和往来抽屉。采购只展示采购历史价，销售单可打印 A5 横版送货单。
- 门店支持收款、预约接单、库存预留、自提及退款。店员只使用授权的门店功能。
- [工作台操作与关闭方法](apps/food_wholesale_cn/商贸工作台.md) · [接口说明](接口.md) · [微信小程序](miniprogram/README.md)

## 首次安装独立试用站

适用于 Windows、WSL 发行版 Ubuntu-24.04、Docker Engine 和 Compose v2。请在本仓库根目录使用 PowerShell。先确认本机没有同名的 Compose 项目、容器或数据卷，且 18169 端口空闲。以下建站命令只适用于新环境。

1. 执行配置脚本，在本机设置新管理员密码。脚本会随机生成数据库密码并创建被 Git 忽略的 `.env`，已有文件时会停止。妥善保管该文件。
2. 创建商贸版的独立容器并等待初始化服务成功退出。首次拉取镜像需要网络。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\configure.ps1
wsl.exe -d Ubuntu-24.04 -- docker compose -p food-wholesale-cn up -d
wsl.exe -d Ubuntu-24.04 -- docker compose -p food-wholesale-cn ps -a
```

3. **只在全新、空白的商贸版体验库执行一次**。以下命令初始化演示公司、客户、商品以及样例入库单。已有营业数据的站点请勿执行。

```powershell
wsl.exe -d Ubuntu-24.04 -- docker compose -p food-wholesale-cn exec -T backend bench --site food.localhost execute food_wholesale_cn.setup.demo
wsl.exe -d Ubuntu-24.04 -- docker compose -p food-wholesale-cn exec -T backend bench --site food.localhost execute food_wholesale_cn.setup.stock
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\apps\food_wholesale_cn\desk.ps1 apply
```

4. 使用 `Administrator` 和新站本机配置的密码登录工作台。可选的演示店员由 `food_wholesale_cn.trial.provision` 独立创建。该函数通过标准输入读取至少 24 位随机初始密码，仅允许管理员在演示站执行。不要将密码写入脚本、命令行参数或 Git。

## 日常启动与恢复

双击 **启动商贸工作台.cmd** 或 **启动门店.cmd**。日常启动只拉起已存在的容器，不会初始化数据库。关闭商贸皮肤用以下命令，将 `disable` 换为 `apply` 即可重新启用。切换前请保存正在编辑的单据。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\apps\food_wholesale_cn\desk.ps1 disable
```

## 开发与测试

无需启动站点即可执行 Python 及小程序离线测试。

```powershell
wsl.exe -d Ubuntu-24.04 -- python3 -B -m unittest discover -s apps/food_wholesale_cn/food_wholesale_cn/tests
node --test miniprogram/tests/client.test.js
```

浏览器检查需要 Node.js 和本机 Edge。安装开发依赖后，在测试进程中提供 `FOOD_TEST_USER` 和 `FOOD_TEST_PASSWORD`。使用对应角色运行 `npm run qa:menus` 或 `npm run qa:desk`。授权店员需先单独创建。环境变量仅供本地测试进程使用，不要提交任何账号配置。

- 浏览器和接口测试默认禁止写单任务。只有一次性演示库才允许设置 `FOOD_TEST_WRITES=1`。
- `FOOD_TEST_FIXTURES=legacy` 和服务端 `test_desk_data.run` 的完整校验依赖特定的已审核销售、退款及收款样本，新库不会自带这些历史单据。
- `FOOD_DESK_EVIDENCE=1` 生成本地截图。截图目录已排除在版本管理之外。
- 微信真机接入还需要独立配置小程序身份与 HTTPS 服务。当前配置仅供本机试用。
