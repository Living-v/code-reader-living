"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerDecoyView = registerDecoyView;
exports.openDecoyView = openDecoyView;
exports.broadcastPage = broadcastPage;
exports.closeAllViews = closeAllViews;
exports.refreshTabTitles = refreshTabTitles;
const vscode = require("vscode");
const reader_1 = require("./reader");
// 所有打开的假代码视图；翻页时全部广播刷新，天然支持分屏/双页。
const panels = new Set();
let hooks = null;
function tabTitle() {
    return vscode.workspace.getConfiguration("codeReader").get("tabTitle", "text_buffer.ts") || "text_buffer.ts";
}
function refreshTabTitles() {
    const title = tabTitle();
    for (const panel of panels)
        panel.title = title;
}
function registerDecoyView(providerHooks) {
    hooks = providerHooks;
}
function openDecoyView(column) {
    // 复用已有阅读面板，避免换书或重复进入阅读时多出相同的页签。
    const existing = panels.values().next().value;
    if (existing) {
        existing.reveal(column ?? vscode.ViewColumn.One, true);
        return existing;
    }
    const panel = vscode.window.createWebviewPanel("codeReader.decoy", tabTitle(), { viewColumn: column ?? vscode.ViewColumn.One, preserveFocus: false }, {
        enableScripts: true,
        retainContextWhenHidden: true
    });
    panels.add(panel);
    panel.onDidDispose(() => panels.delete(panel));
    panel.webview.onDidReceiveMessage((message) => {
        // webview 脚本加载完成后主动要一次当前页，避免首屏空白。
        if (message?.type === "ready") {
            const state = hooks?.getSnapshot?.();
            if (state)
                void panel.webview.postMessage({ type: "update", state });
            return;
        }
        if (message?.type === "metrics") {
            // webview 实测的可容纳字符宽度变化后，触发按新宽度重新分页。
            hooks?.onMetrics?.(message.columns);
            return;
        }
        if (message?.type === "flip" && hooks?.onFlip)
            hooks.onFlip(message.direction);
        // 正文里伪装的章节切换文本（next / before）点击后跳转章节。
        if (message?.type === "chapter" && hooks?.onChapterSwitch)
            hooks.onChapterSwitch(message.direction);
        if (message?.type === "selection" && hooks?.onSelectionAction)
            hooks.onSelectionAction(message.action, { selection: message.selection, highlightId: message.highlightId });
    });
    panel.webview.html = buildHtml();
    return panel;
}
function broadcastPage(state) {
    for (const panel of panels)
        void panel.webview.postMessage({ type: "update", state });
}
function closeAllViews() {
    for (const panel of panels)
        panel.dispose();
    panels.clear();
}
function escapeHtml(value) {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function refreshDecoyViews() {
    for (const panel of panels)
        panel.webview.html = buildHtml();
}
exports.refreshDecoyViews = refreshDecoyViews;
function buildHtml() {
    const templateInfo = typeof hooks?.getDecoyTemplate === "function"
        ? hooks.getDecoyTemplate()
        : reader_1.resolveDecoyTemplate();
    const template = templateInfo.lines;
    const begin = templateInfo.begin;
    const end = templateInfo.end;
    const nonce = Math.random().toString(36).slice(2);
    return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src https: data:;">
<style>
    html, body { margin: 0; padding: 0; height: 100%; overflow-x: hidden; overflow-y: auto; }
    body {
        background: var(--vscode-editor-background);
        color: var(--vscode-editor-foreground);
        font-family: var(--vscode-editor-font-family);
        font-size: var(--vscode-editor-font-size);
    }
    #app { padding: 28px 0 40px 0; }
    .row { display: flex; line-height: 1.6; }
    .lno {
        flex: 0 0 3.5em; text-align: right; padding-right: 1.2em;
        color: var(--vscode-editorLineNumber-foreground);
        user-select: none;
    }
    .code { flex: 1 1 auto; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
    .cmt { color: #6a9955; }
    .cmt-pre { user-select: none; }
    .hl { background: rgba(255, 214, 102, 0.28); border-bottom: 1px solid rgba(255, 214, 102, 0.75); cursor: pointer; }
    .kw { color: #569cd6; }
    .str { color: #ce9178; }
    .dec { color: #dcdcaa; }
    .num { color: #b5cea8; }
    .page { font-weight: 600; }
    .img img { max-width: 60%; max-height: 320px; display: block; margin: 4px 0; }
    /* 左上角章节切换入口：用注释绿保证在深色主题下清晰可见，悬停变亮。 */
    #nav {
        position: fixed; left: 12px; top: 6px;
        color: #6a9955; cursor: pointer; user-select: none; z-index: 10;
    }
    #nav:hover { color: var(--vscode-editor-foreground); }
    .nav:hover { text-decoration: underline; }
    #footer {
        position: fixed; right: 12px; bottom: 6px;
        color: var(--vscode-descriptionForeground);
        font-size: 11px; user-select: none;
    }
    #toolbar {
        position: fixed; z-index: 30; display: flex; gap: 4px;
        background: var(--vscode-editorHoverWidget-background, #252526);
        border: 1px solid var(--vscode-editorHoverWidget-border, #454545);
        padding: 3px; border-radius: 3px;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
    }
    #toolbar button {
        font: inherit; color: inherit;
        background: var(--vscode-button-secondaryBackground, #3a3d41);
        border: none; border-radius: 2px; padding: 2px 8px; cursor: pointer;
    }
    #toolbar button:hover { background: var(--vscode-button-secondaryHoverBackground, #45494e); }
    .hidden { display: none !important; }
</style>
</head>
<body>
<div id="app"></div>
<div id="footer"></div>
<div id="nav"><span class="nav" data-nav="before">&lt; before</span> &nbsp; <span class="nav" data-nav="next">next &gt;</span></div>
<div id="toolbar" class="hidden">
    <button data-act="highlight">划线</button>
    <button data-act="discuss">AI讨论提示词</button>
    <button data-act="unhighlight" class="hidden">取消划线</button>
</div>
<script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const TEMPLATE = ${JSON.stringify(template)};
    const BEGIN = ${begin};
    const END = ${end};
    const escapeHtml = (value) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    // 轻量语法着色：注释、字符串、装饰器、关键字、数字，贴近 VS Code 的 TS 配色。
    function hl(line) {
        const esc = escapeHtml(line);
        // 注意：本函数位于 buildHtml 的模板字符串内，正则的反斜杠必须双写。
        if (/^\\s*(\\/|\\/\\*|\\*)/.test(line))
            return '<span class="cmt">' + esc + '</span>';
        // 单趟匹配各类 token：多趟替换会让前一步注入的 span 标记被后续正则二次加工。
        return esc.replace(/("[^"]*")|(@[A-Za-z_]\\w*)|\\b(import|from|export|const|let|class|extends|function|return|if|else|new|private|public|protected|static|readonly|interface|void|null)\\b|\\b(\\d+)\\b/g, (match, str, dec, kw, num) => '<span class="' + (str ? "str" : dec ? "dec" : kw ? "kw" : "num") + '">' + match + '</span>');
    }
    const toolbar = document.getElementById("toolbar");
    const unhighlightBtn = toolbar.querySelector('[data-act="unhighlight"]');
    let currentSelection = null;
    let currentHighlightId = null;
    function hideToolbar() {
        toolbar.classList.add("hidden");
        currentSelection = null;
        currentHighlightId = null;
    }
    function showToolbar(rect, allowUnhighlight, highlightId) {
        unhighlightBtn.classList.toggle("hidden", !allowUnhighlight);
        currentHighlightId = highlightId || null;
        toolbar.classList.remove("hidden");
        const width = toolbar.offsetWidth || 170;
        const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.left + rect.width / 2 - width / 2));
        const top = Math.max(8, rect.top - 38);
        toolbar.style.left = left + "px";
        toolbar.style.top = top + "px";
    }
    function renderReadingLine(lineIndex, text, highlights) {
        const ranges = [];
        for (const item of highlights || []) {
            if (lineIndex < item.startLine || lineIndex > item.endLine)
                continue;
            const start = lineIndex === item.startLine ? item.startCol : 0;
            const end = lineIndex === item.endLine ? item.endCol : text.length;
            if (end > start)
                ranges.push({ id: item.id, start, end });
        }
        if (!ranges.length)
            return escapeHtml(text);
        ranges.sort((a, b) => a.start - b.start);
        let html = "";
        let cursor = 0;
        for (const range of ranges) {
            const from = Math.max(cursor, range.start);
            const to = Math.min(text.length, range.end);
            if (to <= from)
                continue;
            if (from > cursor)
                html += escapeHtml(text.slice(cursor, from));
            html += '<span class="hl" data-hlid="' + range.id + '">' + escapeHtml(text.slice(from, to)) + '</span>';
            cursor = to;
        }
        if (cursor < text.length)
            html += escapeHtml(text.slice(cursor));
        return html;
    }
    function caretPos(node, offset) {
        const element = node && node.nodeType === 3 ? node.parentElement : node;
        const lineEl = element && element.closest ? element.closest(".ctext") : null;
        if (!lineEl)
            return null;
        const range = document.createRange();
        range.setStart(lineEl, 0);
        try {
            range.setEnd(node, offset);
        }
        catch {
            return null;
        }
        return { line: Number(lineEl.dataset.line), col: range.toString().length };
    }
    function readSelection(sel) {
        if (!sel || sel.isCollapsed || !sel.rangeCount)
            return null;
        const anchor = caretPos(sel.anchorNode, sel.anchorOffset);
        const focus = caretPos(sel.focusNode, sel.focusOffset);
        if (!anchor || !focus)
            return null;
        let start = anchor;
        let end = focus;
        if (start.line > end.line || (start.line === end.line && start.col > end.col))
            [start, end] = [end, start];
        if (start.line === end.line && start.col === end.col)
            return null;
        const node = sel.anchorNode;
        const element = node && node.nodeType === 3 ? node.parentElement : node;
        const mark = element && element.closest ? element.closest(".hl") : null;
        return { startLine: start.line, startCol: start.col, endLine: end.line, endCol: end.col, highlightId: mark ? mark.dataset.hlid : undefined };
    }
    function render(state) {
        hideToolbar();
        const scroller = document.scrollingElement || document.documentElement;
        const savedTop = scroller.scrollTop;
        const rows = [];
        let no = 1;
        const push = (code, cls, img) => {
            rows.push('<div class="row"><span class="lno">' + (img ? '' : no) + '</span><span class="code ' + (cls || '') + (img ? ' img' : '') + '">' + code + '</span></div>');
            no++;
        };
        // 头部与尾部都完整渲染，滚动条可以滚动整段伪装代码；阅读区居中显示。
        const head = TEMPLATE.slice(0, BEGIN + 1);
        const tail = TEMPLATE.slice(END);
        for (const line of head)
            push(hl(line));
        let readZoneStart = -1;
        let readZoneEnd = -1;
        if (state) {
            readZoneStart = rows.length;
            if (state.progressLine)
                push(hl("    " + state.progressLine));
            // 正文织成 JSDoc 注释块，页面尾部补一小段生成代码，模拟真实代码节奏。
            push(hl("    /**"));
            for (let lineIndex = 0; lineIndex < state.lines.length; lineIndex++) {
                const lineHtml = renderReadingLine(lineIndex, state.lines[lineIndex], state.highlights);
                rows.push('<div class="row"><span class="lno">' + no + '</span><span class="code cmt"><span class="cmt-pre">     * </span><span class="ctext" data-line="' + lineIndex + '">' + lineHtml + '</span></span></div>');
                no++;
            }
            push(hl("     */"));
            readZoneEnd = rows.length;
            push(hl('    private _loadChunk' + state.page + '(): void {'));
            push(hl('        this._offset = ' + (state.page - 1) + ';'));
            push(hl('        this._markDirty("chunk-' + state.page + '");'));
            push(hl('    }'));
            push(hl(''));
            for (const url of state.images || [])
                push('<img src="' + url + '" alt="">', "", true);
        }
        else {
            readZoneStart = rows.length;
            push(hl("    /**"));
            push(hl("     * （阅读内容区，开始阅读后显示）"));
            push(hl("     */"));
            readZoneEnd = rows.length;
        }
        for (const line of tail)
            push(hl(line));
        rows.splice(readZoneEnd, 0, "</div>");
        rows.splice(readZoneStart, 0, '<div class="read-zone">');
        document.getElementById("app").innerHTML = rows.join("");
        // DOM 重建后恢复原滚动位置，翻页只替换内容、不把视图拉走。
        scroller.scrollTop = savedTop;
        // 阅读区完全离开视口时（首次进入、切换章节）才定位到它，普通翻页保持原位。
        const zone = document.querySelector(".read-zone");
        if (zone) {
            const rect = zone.getBoundingClientRect();
            if (rect.bottom <= 0 || rect.top >= window.innerHeight)
                zone.scrollIntoView({ block: "center" });
        }
        document.getElementById("footer").textContent = state
            ? state.bookTitle + " · " + state.chapterTitle + " · " + state.page + "/" + state.total + " · " + (state.adaptive ? "自适应" : "固定") + state.columns + "列"
            : "";
    }
    window.addEventListener("message", (event) => {
        if (event.data?.type === "update") {
            render(event.data.state);
            // 翻页重渲染后重测一次列宽，尺寸变化也能被同一入口捕获。
            scheduleMetrics();
        }
    });
    // 只有阅读区内的滚轮翻页；区外交给原生滚动条滚动整段伪装代码。
    let net = 0;
    let timer;
    window.addEventListener("wheel", (event) => {
        if (!event.target?.closest?.(".read-zone"))
            return;
        event.preventDefault();
        net += event.deltaY > 0 ? 1 : -1;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
            if (net !== 0) {
                vscode.postMessage({ type: "flip", direction: net > 0 ? 1 : -1 });
                net = 0;
            }
        }, 180);
    }, { passive: false });
    // 点击委托：render 每次重建 #app 内容，监听器挂在 document 上只注册一次。
    document.addEventListener("click", (event) => {
        const nav = event.target?.closest?.("[data-nav]");
        if (nav) {
            vscode.postMessage({ type: "chapter", direction: nav.dataset.nav === "next" ? 1 : -1 });
            return;
        }
        const mark = event.target?.closest?.(".hl");
        const selection = window.getSelection();
        if (mark && (!selection || selection.isCollapsed)) {
            currentSelection = null;
            currentHighlightId = mark.dataset.hlid;
            showToolbar(mark.getBoundingClientRect(), true, currentHighlightId);
        }
    });
    document.addEventListener("mousedown", (event) => {
        if (!event.target?.closest?.("#toolbar"))
            hideToolbar();
    });
    document.addEventListener("mouseup", (event) => {
        if (event.target?.closest?.("#toolbar"))
            return;
        setTimeout(() => {
            const sel = window.getSelection();
            const info = readSelection(sel);
            if (!info) {
                hideToolbar();
                return;
            }
            const rect = sel.getRangeAt(0).getBoundingClientRect();
            currentSelection = info;
            showToolbar(rect, Boolean(info.highlightId), info.highlightId);
        }, 0);
    });
    toolbar.addEventListener("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
    });
    toolbar.addEventListener("click", (event) => {
        const button = event.target?.closest?.("button[data-act]");
        if (!button)
            return;
        const action = button.dataset.act;
        if (action === "highlight" && currentSelection)
            vscode.postMessage({ type: "selection", action, selection: currentSelection });
        else if (action === "unhighlight" && currentHighlightId)
            vscode.postMessage({ type: "selection", action, highlightId: currentHighlightId });
        else if (action === "discuss")
            vscode.postMessage({ type: "selection", action, selection: currentSelection, highlightId: currentHighlightId });
        hideToolbar();
        window.getSelection()?.removeAllRanges();
    });
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape")
            hideToolbar();
    });
    render(null);
    vscode.postMessage({ type: "ready" });
    // 实测可用宽度：字符探针 + 行号列都实际测量，不按 em 估算。
    let lastColumns = 0;
    let resizeTimer;
    function measureColumns() {
        const charProbe = document.createElement("span");
        charProbe.className = "code";
        charProbe.style.cssText = "position:absolute; visibility:hidden;";
        charProbe.textContent = "M".repeat(100);
        document.body.appendChild(charProbe);
        const charWidth = charProbe.getBoundingClientRect().width / 100;
        charProbe.remove();
        const lnoProbe = document.createElement("span");
        lnoProbe.className = "lno";
        lnoProbe.style.cssText = "position:absolute; visibility:hidden;";
        lnoProbe.textContent = "1";
        document.body.appendChild(lnoProbe);
        const lnoWidth = lnoProbe.getBoundingClientRect().width;
        lnoProbe.remove();
        if (!charWidth)
            return 0;
        const available = document.body.clientWidth - lnoWidth - 12;
        // 留 1 个字符余量，避免估算误差导致最后一个字符贴边被裁。
        return Math.max(20, Math.floor(available / charWidth) - 1);
    }
    function postMetrics() {
        const columns = measureColumns();
        if (!columns || columns === lastColumns)
            return;
        lastColumns = columns;
        vscode.postMessage({ type: "metrics", columns });
    }
    const scheduleMetrics = () => {
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(postMetrics, 200);
    };
    // ResizeObserver 比 window resize 更可靠：分栏拖动、侧栏开合都会触发。
    new ResizeObserver(scheduleMetrics).observe(document.body);
    window.addEventListener("resize", scheduleMetrics);
    postMetrics();
    setTimeout(postMetrics, 600);
</script>
</body>
</html>`;
}
