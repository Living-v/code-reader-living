"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
exports.deactivate = deactivate;
const vscode = require("vscode");
const autoLogin_1 = require("./lib/autoLogin");
const fakeCodeEditor_1 = require("./fakeCodeEditor");
const session_1 = require("./lib/session");
const wereadClient_1 = require("./lib/wereadClient");
const reader_1 = require("./reader");
function safeErrorMessage(error) {
    const raw = error instanceof Error ? error.message : String(error);
    return raw
        .replace(/cookie\s*[:=][^\n]*/gi, "Cookie=[已隐藏]")
        .replace(/(authorization|token|secret|x-wrpa-\d+)\s*[:=]\s*[^\s,;]+/gi, "$1=[已隐藏]")
        .replace(/(wr_skey|wr_vid|skey|uin)=[^;\s]+/gi, "$1=[已隐藏]")
        .slice(0, 500);
}
function isUserCancelled(error) {
    return error instanceof Error && /已取消|cancel/i.test(error.message);
}
let activeShutdownPromise;
function activate(context) {
    const performanceOutput = vscode.window.createOutputChannel("Code Reader 性能");
    const wereadClient = new wereadClient_1.WeReadClient(context.secrets, performanceOutput);
    // 网页登录态 wr_skey 约 90 分钟失效，扩展运行期间定时续期。
    const sessionRenewalTimer = setInterval(() => { void wereadClient.keepSessionAlive(); }, 20 * 60 * 1000);
    const reader = new reader_1.HoverReader(wereadClient, context.globalState, context.globalStorageUri.fsPath);
    // 假代码视图（webview 面板）：滚轮翻页信号 + 页面状态广播到所有打开的视图。
    (0, fakeCodeEditor_1.registerDecoyView)({
        onFlip: (direction) => { void reader.flip(direction); },
        getSnapshot: () => reader.getPageState(),
        onMetrics: (columns) => { void reader.setAdaptiveMetrics(columns); },
        getDecoyTemplate: () => reader.currentDecoyTemplate(),
        // webview 正文里伪装的 next / before 文本触发章节切换。
        onChapterSwitch: (direction) => { void runReaderAction(() => direction > 0 ? reader.nextChapter() : reader.previousChapter()); },
        onSelectionAction: (action, payload) => { void reader.handleSelectionAction(action, payload); }
    });
    reader.onPageChange = (state) => (0, fakeCodeEditor_1.broadcastPage)(state);
    reader.openDecoyView = () => (0, fakeCodeEditor_1.openDecoyView)(vscode.ViewColumn.One);
    reader.closeDecoyView = () => (0, fakeCodeEditor_1.closeAllViews)();
    // 登录流程照搬阅读中心：自动打开 Chrome 扫码捕获登录态，或手动粘贴 Cookie/cURL。
    const loginWeread = async () => {
        const confirmed = await vscode.window.showInformationMessage("自动登录将打开一个独立的 Chrome 窗口。扫码后请打开任意书籍并翻一页；插件会读取该窗口中的 Cookie 和网页授权头，并仅保存到本机 SecretStorage。", { modal: true }, "开始登录");
        if (confirmed !== "开始登录")
            return false;
        try {
            const session = await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: "等待微信读书扫码登录和阅读请求…",
                cancellable: true
            }, (_progress, token) => {
                const controller = new AbortController();
                token.onCancellationRequested(() => controller.abort());
                return (0, autoLogin_1.captureWeReadSession)(controller.signal);
            });
            if (!session)
                return false;
            await wereadClient.setSession(session);
            vscode.window.showInformationMessage("微信读书自动登录成功，登录态已保存。");
            return true;
        }
        catch (error) {
            if (isUserCancelled(error))
                return false;
            vscode.window.showErrorMessage(`微信读书自动登录失败：${safeErrorMessage(error)}`);
            return false;
        }
    };
    const login = vscode.commands.registerCommand("codeReader.login", loginWeread);
    const pasteSession = vscode.commands.registerCommand("codeReader.pasteSession", async () => {
        const action = await vscode.window.showInformationMessage("请先在浏览器登录微信读书网页版，再从开发者工具复制 /web/book/read 请求的 Cookie 或 cURL。", "打开微信读书网页", "粘贴登录态");
        if (action === "打开微信读书网页") {
            await vscode.env.openExternal(vscode.Uri.parse("https://weread.qq.com/"));
            return;
        }
        if (action !== "粘贴登录态")
            return;
        const input = await vscode.window.showInputBox({ prompt: "粘贴 Cookie 或 /web/book/read cURL", password: true, ignoreFocusOut: true });
        if (input === undefined)
            return;
        const session = (0, session_1.parseSession)(input);
        if (!session)
            throw new Error("没有识别到有效 Cookie，请复制完整的 Cookie 或 cURL");
        await wereadClient.setSession(session);
        vscode.window.showInformationMessage("微信读书登录态已保存。");
    });
    const configureApiKey = vscode.commands.registerCommand("codeReader.configureApiKey", async () => {
        const value = await vscode.window.showInputBox({ prompt: "输入微信读书 Skill API Key", placeHolder: "wrk-xxxxxxxx", password: true, ignoreFocusOut: true });
        if (value === undefined)
            return;
        if (!value.trim().startsWith("wrk-"))
            throw new Error("API Key 必须以 wrk- 开头");
        await wereadClient.setApiKey(value.trim());
        vscode.window.showInformationMessage("API Key 已保存。");
    });
    const configureReaderToken = vscode.commands.registerCommand("codeReader.configureReaderToken", async () => {
        const value = await vscode.window.showInputBox({ prompt: "输入微信读书网页 Reader Token（从阅读页 __INITIAL_STATE__ 的 reader.token 获取）", password: true, ignoreFocusOut: true });
        if (value === undefined)
            return;
        await wereadClient.setReaderToken(value.trim());
        vscode.window.showInformationMessage("Reader Token 已保存。");
    });
    const ensureConfigured = async () => {
        if (!await wereadClient.getApiKey()) {
            const configure = await vscode.window.showWarningMessage("请先配置微信读书 API Key。", "立即配置");
            if (configure === "立即配置")
                await vscode.commands.executeCommand("codeReader.configureApiKey");
            if (!await wereadClient.getApiKey())
                return false;
        }
        if (!await wereadClient.getSession()) {
            const configure = await vscode.window.showWarningMessage("请先登录微信读书。", "扫码登录", "粘贴 Cookie");
            if (configure === "扫码登录")
                await loginWeread();
            if (configure === "粘贴 Cookie")
                await vscode.commands.executeCommand("codeReader.pasteSession");
            if (!await wereadClient.getSession())
                return false;
        }
        return true;
    };
    const runReaderAction = async (action) => {
        try {
            if (!await ensureConfigured())
                return;
            await action();
        }
        catch (error) {
            const selected = await vscode.window.showErrorMessage(`微信读书操作失败：${safeErrorMessage(error)}`, "重新选书", "刷新当前章节", "重新登录");
            if (selected === "重新选书")
                await vscode.commands.executeCommand("codeReader.selectBook");
            if (selected === "刷新当前章节")
                await vscode.commands.executeCommand("codeReader.refresh");
            if (selected === "重新登录")
                await loginWeread();
        }
    };
    const openReader = vscode.commands.registerCommand("codeReader.openReader", () => runReaderAction(() => reader.start()));
    const selectBook = vscode.commands.registerCommand("codeReader.selectBook", () => runReaderAction(() => reader.selectBook()));
    const selectChapter = vscode.commands.registerCommand("codeReader.selectChapter", () => runReaderAction(() => reader.selectChapter()));
    const refresh = vscode.commands.registerCommand("codeReader.refresh", () => runReaderAction(() => reader.refresh()));
    const next = vscode.commands.registerCommand("codeReader.next", () => runReaderAction(() => reader.next()));
    const previous = vscode.commands.registerCommand("codeReader.previous", () => runReaderAction(() => reader.previous()));
    const nextChapter = vscode.commands.registerCommand("codeReader.nextChapter", () => runReaderAction(() => reader.nextChapter()));
    const previousChapter = vscode.commands.registerCommand("codeReader.previousChapter", () => runReaderAction(() => reader.previousChapter()));
    const bossKey = vscode.commands.registerCommand("codeReader.bossKey", () => reader.bossKey());
    const clearData = vscode.commands.registerCommand("codeReader.clearData", async () => {
        const confirmed = await vscode.window.showWarningMessage("确定清除已保存的 API Key、Cookie、阅读位置和缓存吗？", { modal: true }, "清除");
        if (confirmed !== "清除")
            return;
        await wereadClient.clear();
        await reader.clearHistory();
        vscode.window.showInformationMessage("登录信息、阅读位置和本地缓存已清除。");
    });
    const configureDecoy = vscode.commands.registerCommand("codeReader.configureDecoy", () => vscode.commands.executeCommand("workbench.action.openSettings", "codeReader.decoyTemplate"));
    const editDecoy = vscode.commands.registerCommand("codeReader.editDecoy", () => vscode.commands.executeCommand("workbench.action.openSettings", "codeReader.decoyTemplate"));
    const configurationListener = vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("codeReader.showStatusBar"))
            void reader.applyConfiguration();
        if (event.affectsConfiguration("codeReader.pageLines") || event.affectsConfiguration("codeReader.commentWidth"))
            void reader.refreshLayout();
        if (event.affectsConfiguration("codeReader.tabTitle"))
            (0, fakeCodeEditor_1.refreshTabTitles)();
        if (["codeReader.decoyTemplate", "codeReader.decoyBeginMarker", "codeReader.decoyEndMarker"].some((key) => event.affectsConfiguration(key))) {
            void reader.refreshDecoyDocument();
            (0, fakeCodeEditor_1.refreshDecoyViews)();
        }
    });
    const shutdown = async () => {
        if (!activeShutdownPromise) {
            activeShutdownPromise = wereadClient.dispose().finally(() => { activeShutdownPromise = undefined; }).catch(() => undefined);
        }
        return activeShutdownPromise;
    };
    context.subscriptions.push(performanceOutput, login, pasteSession, configureApiKey, openReader, selectBook, selectChapter, refresh, next, previous, nextChapter, previousChapter, bossKey, clearData, configureDecoy, editDecoy, configureReaderToken, configurationListener, reader, { dispose: () => clearInterval(sessionRenewalTimer) }, { dispose: () => { void shutdown(); } });
}
async function deactivate() {
    if (activeShutdownPromise)
        await activeShutdownPromise;
}
//# sourceMappingURL=extension.js.map
