# 悦读英语 · 精读工作台

读英文原著，顺便把生词真正记住。

**划词 → AI 结合语境解析 → 一键进单词本 → 按记忆曲线复习 → AI 排每天的计划**，全部在一个本地应用里完成。
为《资本论》英译本这类 19 世纪长句、抽象术语密集的书做的，换任何带文本层的英文 PDF 都一样用。

React 18 · Vite 6 · pdf.js · Express 5 · Capacitor 8（安卓）

![阅读界面](docs/reader.jpg)

## 为什么做这个

读英文原著卡在两个地方：**查词打断阅读节奏**，以及**查完就忘**。

- 查词：划一下就有结果，不需要切到词典 App —— 而且给的是**这本书这个句子里**的意思，不是词典的第三义项。
- 记住：选中即入库，词条带着原文例句；复习用 SM-2 间隔重复，到点才出现。
- 阅读器本身也没将就：翻页是真书那种纸抬起来、底下页逐渐露出的效果；手机上划词不会弹系统那套「复制/全选/分享」菜单。

## 截图

| 翻页到一半 | 手机划词 |
| --- | --- |
| ![翻页](docs/flip.jpg) | ![划词](docs/mobile-select.jpg) |

## 功能速览

| | |
| --- | --- |
| **阅读** | 横向翻书 / 上下滚动两种版式；单页与双页对开；50%–300% 缩放；进度自动保存 |
| **划词** | 桌面原生选词、手机自建长按选词；整句也能选；系统右键菜单与安卓选择菜单都不会来抢 |
| **AI 解析** | 语境义、音标、词性、字面义、例句、搭配辨析、原文上下文；SSE 流式输出 |
| **单词本** | 待复习 / 新词 / 已掌握筛选，搜索含例句，SM-2 复习，卡片自测 |
| **AI 规划** | 按每日时长和当前词汇量生成学习计划，可勾选打卡 |
| **数据** | 全部存在本地 JSON，Key 不出本机；只有 AI 请求会联到 DeepSeek |

## 快速开始

需要 **Node.js 18+**。

```bash
npm install          # 会顺带把 pdf.js 的 cMap / 标准字体同步到 public/
```

**放书**：仓库里没有 PDF（体积大，也避免版权问题）。把你的英文 PDF 放进 `books/`：

```bash
cp ~/Downloads/some-book.pdf books/
```

再按 `src/lib/booklist.js` 里的格式加一条记录（`id` / `file` / `title` / `pages`），重启后就会出现在右上角的书目下拉框里。

**跑起来**：

```bash
npm run serve        # 构建 + 启动，打开 http://127.0.0.1:5178
```

Windows 上也可以直接双击 **`启动悦读英语.bat`**。

**配 AI**：点右上角「配置 AI」，填入 DeepSeek 的 API Key（`sk-` 开头），「测试连接」通过即可。不配也能读、能记词，只是没有 AI 解析和自动释义。

调试（改代码即时生效）：`npm run dev` + 另开一个 `node server/index.js`。

---

## 三个页面

### 1. 阅读

两种版式，底部翻页条最左边的 `↔ / ↕` 一键切换，选择会记住。

**横向翻页（默认）** —— 一张纸绕着书脊翻过去，像真书。

- **翻页动画**：把当前这一屏中间那张"纸"抽走。纸的正面是正在读的右页、背面是下一页，纸底下垫着的是它抬起后要露出的一屏。
  - 0° 时纸盖住右边，看到的就是翻页前那一屏；纸一抬起来，**下面的新页就开始露出来**（不是等翻到一半才整层换掉）；90° 纸侧对镜头只剩一条线；180° 纸落在左边，正好是新的一屏。全程没有"换层"，所以看不到任何跳变。
  - 纸不是一块硬纸板：它被切成 12 条竖片，每条绕自己的左边缘比前一条多转一点点，串起来是一条弧线；贴图用的是真实页面画布的截图，所以弯曲不会把字拉歪。纸面有随角度变化的明暗，书脊一侧有投影，自由边压在底页上还有一条影子。
  - 双页对开时纸绕中间的书脊转、落在左半页；单页时绕页面左边缘转、落到屏幕外。
- **跟手拖动**：手机（或鼠标从页边空白处）往左拖，纸跟着手指走，松手时翻过 30% 就算翻过去，不到就弹回来；快速一甩也算数（停住不动超过 0.1 秒则不算甩）。往右拖是翻回上一页。
- 滚轮、`←` `→`、翻页条箭头同样触发这段动画。从文字上按下拖动仍然是划词，不会误翻。
- 点 `单 / 双` 切换**双页对开**：宽屏上一次看两页，纸围绕中间的**书脊**翻到左半页，书脊有暗影；页码按屏跳（123 → 125）。窄屏（< 640px）自动按单页处理。
- **缩放与适应屏幕**（翻页条右侧）：`⤢` 一键回到适应屏幕（同时清掉平移），`−` `+` 缩放（50%–300%），中间百分比可点回 100%。键盘 `+` `-` `0` 等价。放大后是**重新渲染**的，字不会糊；此时**单指拖动改为平移**页面（会自动夹在边界内），翻页改用箭头/键盘。
- 页面按视口等比缩放，整页永远完整落在屏幕里，没有滚动条。

**上下滚动** —— 长文档式阅读，适合精读细节。

- 滚到哪页页码跟到哪页；只为当前页前后各 2 页渲染画布，几百页也不卡。
- 缩放 `+` `-`、`▭` 按整页高度、点百分比回到适应宽度；高倍缩放时横向可滚。

> 渲染结果按「页码@缩放」缓存最近 12 页（画布 + 文本层坐标）。翻页时同一页被重新挂载能瞬间出图，不用重新等 pdf.js；跳页、来回翻也不会闪白。

**两种版式共用的功能**

- **划词**：拖动选中单词或整句，上方浮出工具条。
  - `✦ AI 解析` → 右侧抽屉给出：语境中的确切含义、音标、词性、字面义、例句、搭配辨析、原文上下文。
  - `＋ 单词本` → **选中即入库**：立刻生成词条并在原文标亮；配了 API Key 的话，释义/音标/例句会在后台自动补上，不用等。选整句也行，整句会作为一张卡片进入单词本。
  - `⧉ 复制` → 复制选中文字（系统右键菜单被关掉了，所以补一个）。
  - 点已有的高亮 → 可回看该词释义、重新解析、或取消标记。
  - **没有系统菜单**：桌面端的浏览器右键菜单被屏蔽（输入框里保留，方便粘贴 Key）；手机端不触发系统选区，安卓那套「复制 / 全选 / 分享」浮动条不会冒出来盖住工具条 —— 手机上划词是自建的（长按 0.38 秒锁词，按住往哪儿拖就扩到哪儿，高亮自己画），见 `src/lib/wordSelect.js`。
- **导航**：底部输入页码回车跳转；点进度条任意位置跳转；滚动时翻页条自动隐去。
- **快捷键**：`←` `→` 前后翻，`PageUp` `PageDown` 滚一屏，`Home` `End` 首尾，`+` `-` 缩放，`0` 回到适应屏幕，`Esc` 关浮层。
- 阅读进度自动保存，切换版式、下次打开都停在同一页。

### 2. 单词本

- 按「待复习 / 新词 / 已掌握」筛选，按加入时间、到期顺序、字母或遇到次数排序，可全文搜索（含原文例句）。
- **开始复习**：卡片式自测，显示答案后选「忘了 / 模糊 / 认识」，用简化的 SM-2 间隔重复排下次复习时间（1 天 → ×1.6 → ×间隔，间隔满 21 天自动标为已掌握）。
- 每行可朗读、跳回原文位置、改释义、删除。
- **✦ AI 整理**：把散落的词按主题分组做成表格，挑出核心词、辨析易混词、给出背诵建议。

### 3. AI 规划

- 填写每天可用时间、目标和备注，点「生成学习计划」：AI 按当前进度排出 7 天日程表（页码 / 精读要点 / 生词目标 / 复习量 / 分钟）和今日清单。
- 清单一律是可勾选的 `- [ ]` 任务，勾选状态会保存，重开计划不丢。
- 计划自动存档，可切换历史计划、复制 Markdown、导出 `.md`。

---

## 数据与文件

| 位置                     | 内容                   |
| ---------------------- | -------------------- |
| `books/`               | 放 PDF，重启后自动出现在书目下拉框  |
| `data/settings.json`   | API Key、接口地址、模型、每日时长 |
| `data/words.json`      | 单词本（含复习进度）           |
| `data/highlights.json` | 页面标记（归一化坐标，缩放后仍对齐）   |
| `data/plans.json`      | 学习计划与勾选状态            |
| `data/books.json`      | 每本书的页码与阅读进度          |

API Key 只写在本机 `data/settings.json`，不上传任何第三方；AI 请求由本地 Node 转发到 DeepSeek。

---

## 技术说明

- 前端：React 18 + Vite，PDF 由 `pdfjs-dist` 渲染到 canvas；文本层用 `textContent` 自行定位（按 `item.width` 做 `scaleX` 校正），因此浏览器原生划词在 PDF 上可用。
- 连续滚动用「前缀高度表 + 上下占位块」做虚拟化：每页高度已知（`pageHeight × scale`），只为可视窗口 ±2 页挂载 canvas，滚动条长度与位置始终准确。
- 后端：Express 5，负责静态资源、JSON 存储与 DeepSeek 代理（避免浏览器跨域、也避免 Key 暴露在前端）。
- AI：`deepseek-chat` 默认。解析走 JSON 模式，计划/整理走 SSE 流式输出。
- 提示词在 `server/ai.js`，可自行调整语气与输出结构。

## 已知边界

- 只支持带文本层的 PDF；纯扫描件需要先 OCR。
- 单词本几条数据用 JSON 存储，几千词规模无压力；上万词建议换 SQLite。
- AI 解析结果是参考，专有术语（如 value / labour-power）以权威译本为准。

---

## 安卓版（APK）

同一套前端代码打包成 Capacitor 应用，三卷《资本论》直接打进安装包，**装完即用、不需要电脑、不需要联网也能读**（只有 AI 解析/规划需要联网）。

### 目录约定

| 位置 | 说明 |
| --- | --- |
| `capacitor.config.json` | 应用 ID `com.yuedu.english`、名称「悦读英语」、`androidScheme: https`、已开启 `CapacitorHttp`（绕过 WebView 跨域，直连 DeepSeek） |
| `android/` | 原生工程，用 Android Studio 打开就是完整项目 |
| `android/app/src/main/assets/public/` | 构建产物 + 三本 PDF（`npx cap sync` 自动同步，别手改） |
| `scripts/copy-books.mjs` | 构建后把 `books/*.pdf` 复制进 `dist/books`，`cap sync` 才能带进 APK |

### 手机端与桌面端的差异

- **数据层**：安卓上没有 Node 后端，`src/lib/nativeApi.js` 用 `localStorage` 实现同一套接口，前端代码零改动（`src/lib/api.js` 按 `window.Capacitor` 自动切换）。
- **AI 请求**：手机上直接 `fetch` DeepSeek（桌面是本地 Node 代理）。Key 存在应用私有存储里，不随安装包分发。
- **PDF 载入**：手机走 `fetch → ArrayBuffer → pdfjs` 而不是 Range 请求，避开 WebView 对本地资源分段读取的兼容问题。
- **划词**：桌面用浏览器的原生选区（`mouseup` 时读 `window.getSelection()`）。触屏**不用**原生选区 —— 安卓一有选区就弹自己的浮动菜单，JS 关不掉；所以触屏下设 `user-select: none`，改用 `src/lib/wordSelect.js` 自己算 Range：长按锁住手指下的单词，拖动按 `wordAt` 合并成一段，高亮用 `.sel-preview` 画。Range 不进 `window.getSelection()`，系统就不会弹菜单。轻点仍走原来的「点高亮看释义」。
- **留白**：窄屏把左右留白从 80px 收到 18px，页面才能真正铺满手机宽度。
- **翻页**：桌面和手机共用 `BookFlip`（3D 翻纸 + 跟手拖动）。手机单指横向拖动翻页，放大后单指改为平移；鼠标从文字上拖仍是划词，从页边空白拖才翻页。
- **缩放**：翻页模式直接改渲染倍率（模糊不了），平移只做 translate，边界在 `BookFlip` 里夹住。

### 翻页模型（改动画前先看这段）

`BookFlip` 里一次翻页由三样东西组成，都在 `buildTurn()` 里算：

| 记号 | 含义 |
| --- | --- |
| `base` | 纸抽走后**垫在底下**的页。对开时是 `[低槽左页, 高槽右页]`（如 3 \| 6），单页时是下一页 |
| `sheet.front` | 被翻那张纸的正面 = 低槽的右页（如 4） |
| `sheet.back` | 它的背面 = `front + 1`（如 5），单页模式下留白 |

纸绕 `leaf` 的左边缘（对开时正好是书脊）从 `0°` 转到 `-180°`。**底页全程不变**，所以：
翻页前看到 `3|4`（纸盖住右边）→ 抬起来露出 `6` → 落到左边露出背面的 `5` → 结束时是 `5|6`。
这条链路完全没有"换层"，任何"翻到一半换一屏"的写法都会跳，别改回去。

曲面是假的，靠 12 条竖片串出来：每条绕自己左边缘转 `a + bend*u^1.6`（`u` 是该片在纸上的位置），
`bend = sin|a| * 20°`，于是靠书脊那半边几乎不动、弯集中在自由边，平躺时 `bend = 0`（不然起翻会跳）。
每片贴的是整页画布截图的对应竖条，所以弯曲不会拉伸文字；背面贴图预先水平镜像，纸转过 90° 后正好摆正。
每片另有 `opacity` 随角度调的暗影，`.leaf-cast` 从书脊铺到自由边当投影，`.bk-seg-edge` 是自由边压在底页上的那条影子。

⚠️ 别把书页竖片的类名写成 `.seg` —— 底部"单/双""滚动/翻页"切换器已经占了 `.seg`，它的
`padding` / `border` / `border-radius` 会把竖片撑变形。竖片一律用 `.bk-seg` / `.bk-seg-shade` / `.bk-seg-edge`。

### 已经有编好的 APK

```
发布/悦读英语-1.0.apk          已签名 release，15 MB，装这个
发布/悦读英语-1.0-debug.apk    调试版，出问题时用来抓 logcat
```

拷进手机点开安装即可（首次要允许「安装未知来源应用」）。装完打开就能读，三本书在包里，不联网也能用；只有 AI 解析/规划需要 Key 和网络。

### 工具链

`npm run apk` 会先找工程内的便携工具链（`.workbuddy/toolchain/`，开发机上的临时目录，不在仓库里），找不到就退回系统的 `JAVA_HOME` / `ANDROID_HOME` / `gradlew`。所以换台机器只要装了 **JDK 17+** 和 **Android SDK（platform 36 + build-tools）**，或者干脆装个 Android Studio，就能直接出包。

### 出 release 包

签名密钥放在 `android/keystore/`，口令写在 `android/keystore.properties` —— **这两个都已被 `.gitignore` 排除，仓库里没有**。第一次出 release 包时自己生成一份：

```bash
mkdir -p android/keystore
keytool -genkeypair -v -keystore android/keystore/release.jks \
  -alias yuedu -keyalg RSA -keysize 2048 -validity 10950

cat > android/keystore.properties <<'PROPS'
storeFile=keystore/release.jks
storePassword=你的口令
keyAlias=yuedu
keyPassword=你的口令
PROPS
```

> 这份 jks 要留着。以后发更新包必须用同一份签名，否则手机装不上新版本，只能先卸载（本地数据会一起没）。

然后 `npm run apk -- release`，产物在 `android/app/build/outputs/apk/release/app-release.apk`。

### 装到手机后要做的两件事

1. 点右上角「配置 AI」，填 DeepSeek Key —— 手机上没有 `data/settings.json`，Key 保存在本机应用数据里，卸载即清除。
2. 阅读进度、单词本、计划都只存在手机本地。换机不会自动同步（想同步得自己接个后端）。

### 装上去有问题怎么办

包是在本机编出来的，但**没有真机/模拟器实测过**（机器上没有 Android 设备）。如果装上出现白屏或闪退，按这个顺序看：

1. 手机开 USB 调试，电脑装 platform-tools（已在 `.workbuddy/toolchain/sdk/platform-tools`），跑
   `adb logcat -s Capacitor:V CapacitorConsole:V chromium:V` 抓日志。
2. 白屏多半是前端崩了。`capacitor.config.json` 里 `webContentsDebuggingEnabled: true` 已开着，
   手机连电脑后在桌面 Chrome 打开 `chrome://inspect` 就能像调试网页一样看控制台。
3. 页面能开但书打不开：确认 `npx cap sync android` 跑过、`android/app/src/main/assets/public/books/` 里有三个 PDF。

### 换书 / 加书

把 PDF 放进 `books/`，改 `src/lib/booklist.js` 里的条目（`id` / `file` / `title` / `pages`），再跑一次 `npm run android`。`pages` 填错不影响打开，只是页码进度条百分比会不准。

### 图标与启动图

`android/app/src/main/res/` 下的图标是本地脚本用 canvas 渲染出来的（没有提交进仓库）。要换图标，用 Android Studio 的 Image Asset 生成，或者自己放一套 `mipmap-*/ic_launcher.png`。启动屏 `drawable/splash.xml` 用纸张色底 + 居中 logo；Android 12+ 单独走了 `windowSplashScreenAnimatedIcon`（圆形裁切，所以那张只放印章不放文字）。

---

## 目录结构

```
src/
  components/   Reader（阅读器）/ BookFlip（翻书动画）/ PdfPage（单页渲染）
                Notebook（单词本）/ PlanView（AI 规划）/ LookupPanel（解析抽屉）
  lib/          api.js（桌面走 Express、手机走 localStorage）/ wordSelect.js（手机自建划词）
server/         Express：静态资源 + JSON 存储 + DeepSeek 代理（提示词在 ai.js）
scripts/        copy-books（把书拷进 dist）/ sync-pdfjs-assets / apk（一条命令出包）
android/        Capacitor 原生工程，用 Android Studio 可直接打开
books/          放 PDF，不进仓库
data/           运行时数据，不进仓库
```

## 许可

代码以 [MIT](LICENSE) 发布。仓库里不含任何书籍 PDF；自行放入的 PDF 请确保你有权使用。
