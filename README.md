# 一单查价 · 车辆维修合同核价（SS02）

[打开一单查价](https://cuic19053-hue.github.io/yonglian-repair-audit/)

导入车辆维修报价单和合同价目表，逐行核对配件名称、规格、计价单位与合同单价。页面保留维修单原行、匹配依据和待复核项，可导出带来源的 UTF-8 CSV。合成示例中，启动蓄电池的已确认超价差额为 **（520 − 480）× 2 = 80 元**。规格不明、目录外或疑似重复的项目留待人工核实。

## 本机运行

使用 Node.js 22.12 或更新版本，在项目根目录执行以下命令。

```sh
npm ci
npm run build
npm start
```

打开 [本机首页](http://127.0.0.1:4187/)。服务只监听回环地址，可用 `PORT` 改端口。开发时可使用 `npm run dev`，支持热更新和相同的本机 OCR 接口。两个命令共用默认端口，选择一种运行方式即可。

## 试用与导出

1. 点击示例中的维修单原图，选择「下载模拟维修单 PNG」。
2. 点击「导入维修单与合同」，将 PNG 选作维修单，合同价目表选择「使用示例」。也可以分别导入 UTF-8 CSV 或 XLSX 首张工作表，模板可在导入框内下载。
3. 对照原图检查 OCR 草稿，修正名称、规格、单位、数量和维修单价。勾选复核确认并应用后，点击「导出核价明细」。导出的四行包含已确认的 80 元差额及尚待核实的项目。

本机回环地址使用 macOS Vision 识别中英文，需要可运行的 Swift 工具链。接口为 `POST /api/repair-ocr`，请求体是 PNG 或 JPEG 原始字节，上限 8 MiB。响应中的 `words` 包含文字、以左上角为原点的归一化坐标和置信度。Linux 可使用表格核价和手工录入，本机 Vision 接口返回 HTTP 503。

## 独立静态发布

`src/` 是可编辑源码。`npm run build` 生成仓库根目录的 `index.html`，可在 GitHub Pages 选择分支根目录发布。复制到其他静态空间时，将 `index.html`、`vision-ocr/` 和 `THIRD_PARTY_NOTICES.txt` 放在同一级目录。`.nojekyll` 已随仓库提供。

通过静态站点域名打开页面时，照片由浏览器中的 Tesseract.js 识别。页面按需从同源目录读取引擎及简体中文、英文模型，照片保留在设备上。直接双击 HTML 可核价、使用表格或手工录入照片明细。组件和模型署名见 [第三方声明](./THIRD_PARTY_NOTICES.txt) 和 [OCR 资产清单](./vision-ocr/NOTICE.txt)。

## 验证

```sh
npm test
npm run test:browser
```

第二条命令需要先在另一个终端运行 `npm start`。浏览器测试使用无头 Chromium，在 macOS 可自动使用 Google Chrome，也可通过 `CHROME_PATH` 指定可执行文件或用 `npx playwright-core install chromium` 安装测试浏览器。可通过 `TEST_URL` 指向静态站点首页。测试覆盖核价、凭据复核、CSV 导出、真实浏览器 OCR、窄屏布局与异常输入。
