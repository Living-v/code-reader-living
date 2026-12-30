# Code Reader（伪装成代码的阅读器）

一个把阅读内容伪装成 TypeScript 源码窗口的 VS Code 扩展。书源为微信读书；阅读界面看起来像一个普通的 `text_buffer.ts` 文件，正文被织进 JSDoc 注释块，头尾保留你自己的伪装代码。

> 这是第三方非官方插件，与微信读书官方无关。请自行评估使用第三方书源服务条款的风险。

## 功能

- **伪装阅读窗口**：标题默认显示为 `text_buffer.ts`（可在设置中改成任意文件名），正文伪装成注释，可自定义模板的头尾代码。
- **分页阅读**：每页行数由 `codeReader.pageLines` 固定；宽度按窗口自适应。
- **滚轮翻页**：只有在正文区域内滚轮才翻页；区域外滚动整段伪装代码，不会误翻。
- **老板键**：`Ctrl+Alt+B` 一键收起/恢复阅读窗口。
- **划线与讨论**：可选中正文做本地划线，点「AI讨论提示词」把书名、章节和划线上下文复制到剪贴板，粘贴到任意 AI 聊天中展开讨论。
- **进度记录**：本地保存阅读进度，并上报书源服务端。

## 开始使用

本插件的所有操作都通过**命令面板**调用：按 `Ctrl+Shift+P`（macOS 为 `Cmd+Shift+P`），输入 `阅读：` 即可看到全部命令，下文提到的 `阅读：xxx` 都在这里执行。

1. 登录书源，任选其一：
   - `阅读：扫码登录微信读书`：需要本机已安装 **Chrome 或 Edge**，扫码后在网页里打开一本书并翻一页，插件会自动捕获会话。
   - `阅读：粘贴 Cookie 登录`：手动粘贴 Cookie 或 `/web/book/read` 的 cURL。
   - `阅读：配置 API Key`：使用你自己的书源 API Key。
   - `阅读：配置 Reader Token`：可选；当网页登录态缺少 token 时，用它补全阅读上报签名。token 从阅读页 `window.__INITIAL_STATE__` 的 `reader.token` 获取，保存在本机 SecretStorage，不会随插件分发。
2. `阅读：书架` 选书 → `阅读：目录` 选章 → `阅读：开始阅读` 打开伪装窗口。
3. 翻页：`阅读：下一页/上一页`，或在正文区滚轮；章节切换见命令面板。

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl+Alt+→` | 下一页 |
| `Ctrl+Alt+←` | 上一页 |
| `Ctrl+Alt+↓` | 下一章 |
| `Ctrl+Alt+↑` | 上一章 |
| `Ctrl+Alt+B` | 老板键 |
| `Ctrl+Shift+P` | 打开命令面板，输入 `阅读：` 调用全部命令 |

## 设置

| 设置项 | 说明 | 默认值 |
| --- | --- | --- |
| `codeReader.tabTitle` | 伪装窗口的标签标题 | `text_buffer.ts` |
| `codeReader.pageLines` | 每页显示的正文行数 | `12` |
| `codeReader.commentWidth` | 每行宽度，`0` 为自适应 | `0` |
| `codeReader.showStatusBar` | 状态栏显示页码 | `true` |
| `codeReader.scrollPaging` | 滚轮翻页 | `true` |
| `codeReader.decoyTemplate` | 伪装文件初始模板 | 空 |
| `codeReader.decoyBeginMarker` | 插入区起始标记 | `[reader:begin]` |
| `codeReader.decoyEndMarker` | 插入区结束标记 | `[reader:end]` |

自定义伪装代码：在设置中编辑 `codeReader.decoyTemplate`，两个标记之外的头尾代码会完整保留；插件不会在磁盘生成真实的 `text_buffer.ts` 文件。

## 隐私

Cookie、API Key 等凭据保存在 VS Code 的 SecretStorage 中，不会写入普通设置文件，也不会随插件打包分发。
