"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.HoverReader = void 0;
const vscode = require("vscode");
const node_fs = require("node:fs");
const node_path = require("node:path");
const chapterDisplay_1 = require("./lib/chapterDisplay");
const bookshelfItems_1 = require("./lib/bookshelfItems");
// 划线讨论随原文携带的前后文字符数，取当前章节内以划线为中心的最大范围。
const AI_CONTEXT_CHARS = 8000;
// 全角字符（中日韩、全角标点）在等宽字体下占 2 个半角单位宽。
const WIDE_CHAR = /[\u1100-\u115F\u2E80-\u303E\u3040-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/;
function charUnits(ch) {
    return WIDE_CHAR.test(ch) ? 2 : 1;
}
// 按行分页：段落按显示宽度（半角单位）软换行成显示行，再按 pageLines 行切成页。
// 插图占位符是单字符，换行切分不会把它切断，每页占位符计数仍然准确。
function buildLineFragments(title, text, pageLines, wrapWidth) {
    const lines = [];
    if (title.trim())
        lines.push(title.trim());
    for (const paragraph of text.split("\n")) {
        const content = paragraph.trim();
        if (!content) {
            lines.push("");
            continue;
        }
        let start = 0;
        while (start < content.length) {
            let units = 0;
            let end = start;
            for (; end < content.length; end++) {
                const cost = charUnits(content[end]);
                if (units + cost > wrapWidth && end > start)
                    break;
                units += cost;
            }
            lines.push(content.slice(start, end));
            start = end;
        }
    }
    const fragments = [];
    for (let start = 0; start < lines.length; start += pageLines) {
        const page = lines.slice(start, start + pageLines).join("\n");
        if (page.trim())
            fragments.push(page);
    }
    return fragments;
}
// 选区按当前页显示行归一化并夹到行范围内。
function normalizeSelection(selection, lines) {
    if (!selection || !lines.length)
        return undefined;
    const clamp = (line, col) => {
        const targetLine = Math.max(0, Math.min(lines.length - 1, Number(line) || 0));
        const targetCol = Math.max(0, Math.min(lines[targetLine].length, Number(col) || 0));
        return { line: targetLine, col: targetCol };
    };
    let start = clamp(selection.startLine, selection.startCol);
    let end = clamp(selection.endLine, selection.endCol);
    if (start.line > end.line || (start.line === end.line && start.col > end.col))
        [start, end] = [end, start];
    if (start.line === end.line && start.col === end.col)
        return undefined;
    return { startLine: start.line, startCol: start.col, endLine: end.line, endCol: end.col };
}
// 去掉换行的整页文本偏移换算。
function offsetToLineCol(lines, offset) {
    let consumed = 0;
    for (let index = 0; index < lines.length; index++) {
        const length = lines[index].length;
        if (offset <= consumed + length)
            return { line: index, col: Math.max(0, offset - consumed) };
        consumed += length;
    }
    const last = lines.length - 1;
    return { line: last, col: lines[last]?.length || 0 };
}
function joinedOffset(lines, line, col) {
    let offset = 0;
    for (let index = 0; index < line; index++)
        offset += lines[index].length;
    return offset + col;
}
function displayOffset(lines, line, col) {
    let offset = 0;
    for (let index = 0; index < line; index++)
        offset += lines[index].length + 1;
    return offset + col;
}
// 伪装文件内容：一段普通-looking 的 TS 工具代码，正文只出现在悬浮层里。
// 内容足够长以便在编辑器中产生滚动，滚轮翻页依赖这一点。
const decoyTemplate_1 = require("./decoyTemplate");
const DECOY_SOURCE = decoyTemplate_1.DECOY_SOURCE;
exports.DECOY_SOURCE = DECOY_SOURCE;
let decoyTemplateWarningShown = false;
function decoyInfoFromSource(source, beginMarker, endMarker) {
    const lines = source.replace(/\r\n?/g, "\n").split("\n");
    return {
        source: lines.join("\n"), lines, beginMarker, endMarker,
        begin: lines.findIndex((line) => line.includes(beginMarker)),
        end: lines.findIndex((line) => line.includes(endMarker))
    };
}
// 伪装模板与插入区标记来自插件设置，自定义模板缺少标记时退回内置模板。
function resolveDecoyTemplate() {
    const config = vscode.workspace.getConfiguration("codeReader");
    const custom = config.get("decoyTemplate", "");
    const useCustom = typeof custom === "string" && custom.trim().length > 0;
    let beginMarker = useCustom ? config.get("decoyBeginMarker", "[reader:begin]") : "[reader:begin]";
    let endMarker = useCustom ? config.get("decoyEndMarker", "[reader:end]") : "[reader:end]";
    let info = decoyInfoFromSource(useCustom ? custom : DECOY_SOURCE, beginMarker, endMarker);
    if (info.begin < 0 || info.end <= info.begin) {
        beginMarker = "[reader:begin]";
        endMarker = "[reader:end]";
        info = decoyInfoFromSource(DECOY_SOURCE, beginMarker, endMarker);
        if (!decoyTemplateWarningShown) {
            decoyTemplateWarningShown = true;
            void vscode.window.showWarningMessage("codeReader.decoyTemplate 缺少有效的插入区标记，已使用内置模板。");
        }
    }
    else {
        decoyTemplateWarningShown = false;
    }
    return info;
}
exports.resolveDecoyTemplate = resolveDecoyTemplate;
class HoverReader {
    client;
    state;
    globalStoragePath;
    statusItem;
    hoverProvider;
    decoyUri;
    // 页面状态回调：每次翻页后推送给假代码视图广播。
    onPageChange;
    // 打开/关闭假代码视图的钩子，由 extension 注入（webview 面板方案）。
    openDecoyView;
    closeDecoyView;
    // 宽度自适应由 webview 实测上报的每行列数。
    adaptiveWidth;
    // 滚轮翻页状态。
    scrollSubscription;
    scrollTimer;
    suppressScroll = false;
    lastScrollLine;
    markerLine;
    // 阅读状态。
    book;
    chapters = [];
    chapterIndex = 0;
    fragments = [];
    fragmentIndex = 0;
    chapterImages = [];
    fragmentImages = [];
    reading = false;
    visible = false;
    // 阅读时长累计与进度上报状态。
    progressTimer;
    progressSending = false;
    pendingReadMs = 0;
    lastTickAt = 0;
    lastProgressSentAt = 0;
    constructor(client, state, globalStoragePath) {
        this.client = client;
        this.state = state;
        this.globalStoragePath = globalStoragePath;
        this.statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
        this.statusItem.name = "阅读页码";
        this.statusItem.command = "codeReader.next";
        this.applyConfiguration();
        this.registerScrollPaging();
    }
    lastBookKey() { return "codeReader.lastBookId"; }
    lastBookDetailsKey() { return "codeReader.lastBook"; }
    lastChapterKey(bookId) { return `codeReader.lastChapterUid.${bookId}`; }
    lastFragmentKey(bookId, chapterUid) { return `codeReader.lastFragmentIndex.${bookId}.${chapterUid}`; }
    pageLines() {
        // 每页正文行数完全由用户设置决定，高度不随面板变化；旧配置残留的 0 回落到默认值。
        const configured = vscode.workspace.getConfiguration("codeReader").get("pageLines", 12);
        return configured > 0 ? configured : 12;
    }
    wrapWidth() {
        // commentWidth <= 0 表示自适应：使用 webview 实测的列宽，尚未测得前先给 80。
        const configured = vscode.workspace.getConfiguration("codeReader").get("commentWidth", 0);
        if (configured > 0)
            return configured;
        return this.adaptiveWidth || 80;
    }
    // 只按 webview 实测的列宽重排；行数由用户设置，不参与自适应。
    async setAdaptiveMetrics(columns) {
        if (!columns || columns === this.adaptiveWidth)
            return;
        this.adaptiveWidth = columns;
        if (this.reading)
            await this.refreshLayout();
    }
    applyConfiguration() {
        const show = vscode.workspace.getConfiguration("codeReader").get("showStatusBar", true);
        if (this.visible && show && this.reading)
            this.statusItem.show();
        else
            this.statusItem.hide();
    }
    // 行数/换行宽度设置变化后，重新切分当前章节并按原页码继续。
    async refreshLayout() {
        if (!this.reading || !this.book || !this.chapters.length) {
            this.applyConfiguration();
            return;
        }
        const chapter = this.chapters[this.chapterIndex];
        const text = await this.client.getChapterText(this.book.bookId, chapter, false).catch(() => undefined);
        if (!text)
            return;
        await this.applyLoadedChapter(this.chapterIndex, chapter, text, false, this.fragmentIndex);
    }
    // 创建（或复用）伪装文件。放在 globalStorage 里，不进任何工作区。
    async ensureDecoyDocument() {
        if (!this.decoyUri) {
            const directory = node_path.join(this.globalStoragePath, "assets");
            await node_fs.promises.mkdir(directory, { recursive: true });
            const file = node_path.join(directory, "text_buffer.ts");
            // 文件不存在时用设置里的模板初始化；之后以文件里的手动编辑为准。
            const { source } = resolveDecoyTemplate();
            const existing = await node_fs.promises.readFile(file, "utf8").catch(() => undefined);
            if (existing !== source)
                await node_fs.promises.writeFile(file, source, "utf8");
            this.decoyUri = vscode.Uri.file(file);
        }
        if (!this.hoverProvider) {
            const reader = this;
            // 伪装文件在工作区外，不能用 glob pattern 选择器，注册后按路径精确过滤。
            // 正文已常驻编辑器注释区，悬浮层只补充页码信息和插图。
            this.hoverProvider = vscode.languages.registerHoverProvider({ scheme: "file", language: "typescript" }, {
                provideHover(document, position) {
                    if (!reader.decoyUri || document.uri.toString() !== reader.decoyUri.toString())
                        return undefined;
                    const line = document.lineAt(position.line).text;
                    const bounds = reader.locateReadingBlock(document);
                    const inBlock = bounds.begin >= 0 && position.line > bounds.begin && position.line < bounds.end;
                    if (!line.includes("pageAnchor") && !inBlock)
                        return undefined;
                    return reader.providePageHover();
                }
            });
        }
        return this.decoyUri;
    }
    // 伪装模板直接来自设置，插入区换成占位行供 webview 渲染，不依赖磁盘文件。
    currentDecoyTemplate() {
        const info = resolveDecoyTemplate();
        if (info.begin < 0 || info.end <= info.begin)
            return info;
        const lines = [...info.lines];
        lines.splice(info.begin + 1, info.end - info.begin - 1, "    // （阅读内容区，由阅读器自动维护）");
        return decoyInfoFromSource(lines.join("\n"), info.beginMarker, info.endMarker);
    }
    async editDecoyDocument() {
        const uri = await this.ensureDecoyDocument();
        const document = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(document, { preview: false, viewColumn: vscode.ViewColumn.One });
    }
    // 内容区边界：两条哨兵注释之间是正文注释块。
    locateReadingBlock(document) {
        const { beginMarker, endMarker } = resolveDecoyTemplate();
        const lines = document.getText().split("\n");
        return {
            begin: lines.findIndex((line) => line.includes(beginMarker)),
            end: lines.findIndex((line) => line.includes(endMarker))
        };
    }
    // 设置变更后重建伪装文件，并立即把当前页写回插入区。
    async refreshDecoyDocument() {
        if (!this.decoyUri)
            return;
        await this.updatePageBlock();
        this.onPageChange?.(this.getPageState());
    }
    // 把当前页正文写入伪装文件的注释内容区，常驻编辑器，不依赖悬浮层。
    async updatePageBlock() {
        if (!this.decoyUri || !this.reading)
            return;
        this.suppressScroll = true;
        const document = await vscode.workspace.openTextDocument(this.decoyUri);
        const { begin, end } = this.locateReadingBlock(document);
        if (begin < 0 || end < 0 || end <= begin)
            return;
        const raw = this.fragments[this.fragmentIndex] || "";
        const body = raw.replace(/\uFFFC/g, "").trim();
        const content = [this.progressComment()];
        if (body)
            content.push(...body.split("\n").map((line) => line.trim() ? "// " + line.trim() : "//"));
        else
            content.push("//（暂无内容）");
        const edit = new vscode.WorkspaceEdit();
        edit.replace(this.decoyUri, new vscode.Range(new vscode.Position(begin + 1, 0), new vscode.Position(end, 0)), content.join("\n") + "\n");
        await vscode.workspace.applyEdit(edit);
        this.markerLine = Math.floor((begin + 1 + end) / 2);
        this.revealMarker(vscode.window.activeTextEditor);
    }
    async openDecoyEditor() {
        // 假代码视图由 extension 注入打开逻辑（webview 面板，标题伪装成源码文件）。
        if (this.openDecoyView) {
            this.openDecoyView();
            this.onPageChange?.(this.getPageState());
            return;
        }
        // 未注入 webview 时不再回退到真实文件，避免生成多余的 text_buffer.ts 标签。
        void vscode.window.showWarningMessage("阅读视图未就绪，请重新加载窗口。");
    }
    // 翻页后把锚点行重新居中。整个滚轮翻页闭环：滚动 → 翻页 → 锚点回中 → 可继续滚动。
    revealMarker(editor) {
        if (this.markerLine === undefined || this.markerLine < 0 || !this.decoyUri)
            return;
        if (!editor || editor.document.uri.toString() !== this.decoyUri.toString())
            return;
        this.suppressScroll = true;
        const line = editor.document.lineAt(this.markerLine);
        editor.revealRange(new vscode.Range(this.markerLine, line.firstNonWhitespaceCharacterIndex, this.markerLine, line.range.end.character), vscode.TextEditorRevealType.InCenter);
        this.lastScrollLine = this.markerLine;
        setTimeout(() => { this.suppressScroll = false; }, 250);
    }
    // 滚轮翻页：监听伪装文件的滚动，滚动停止后按方向翻一页；其他编辑器不受影响。
    registerScrollPaging() {
        if (this.scrollSubscription)
            return;
        this.scrollSubscription = vscode.window.onDidChangeTextEditorVisibleRanges((event) => {
            if (this.suppressScroll || !this.reading || !this.visible || !this.decoyUri || this.markerLine === undefined)
                return;
            if (!vscode.workspace.getConfiguration("codeReader").get("scrollPaging", true))
                return;
            if (event.textEditor.document.uri.toString() !== this.decoyUri.toString())
                return;
            const firstLine = event.visibleRanges[0]?.start.line ?? -1;
            if (firstLine < 0)
                return;
            const previousLine = this.lastScrollLine;
            this.lastScrollLine = firstLine;
            if (previousLine === undefined || previousLine === firstLine)
                return;
            const direction = firstLine > previousLine ? 1 : -1;
            if (this.scrollTimer)
                clearTimeout(this.scrollTimer);
            this.scrollTimer = setTimeout(() => {
                this.scrollTimer = undefined;
                void (direction > 0 ? this.next() : this.previous());
            }, 180);
        });
    }
    // 当前页快照：推送给所有假代码视图。
    getPageState() {
        if (!this.reading || !this.book || !this.chapters.length)
            return undefined;
        const chapter = this.chapters[this.chapterIndex];
        const lines = this.currentPageLines();
        return {
            bookTitle: this.book.title,
            chapterTitle: chapter.title,
            page: this.fragmentIndex + 1,
            total: this.fragments.length,
            progressLine: this.progressComment(),
            lines,
            highlights: this.getPageHighlightRanges(lines),
            images: this.fragmentImages[this.fragmentIndex] || [],
            columns: this.wrapWidth(),
            adaptive: (vscode.workspace.getConfiguration("codeReader").get("commentWidth", 0) || 0) <= 0
        };
    }
    bookProgressPercent() {
        if (!this.book || !this.chapters.length)
            return 0;
        const chapterFraction = Math.min(1, (this.fragmentIndex + 1) / Math.max(1, this.fragments.length));
        const totalWords = this.chapters.reduce((sum, item) => sum + Math.max(0, Number(item.wordCount) || 0), 0);
        let ratio;
        if (totalWords > 0) {
            const before = this.chapters.slice(0, this.chapterIndex).reduce((sum, item) => sum + Math.max(0, Number(item.wordCount) || 0), 0);
            const currentWords = Math.max(0, Number(this.chapters[this.chapterIndex]?.wordCount) || 0);
            ratio = (before + currentWords * chapterFraction) / totalWords;
        }
        else {
            ratio = (this.chapterIndex + chapterFraction) / this.chapters.length;
        }
        return Math.max(0, Math.min(100, Math.round(ratio * 100)));
    }
    // 伪装成注释的纯文本进度条，例如 // [====>     ] 35%。
    progressComment() {
        const percent = this.bookProgressPercent();
        const width = 10;
        const filled = Math.min(width - 1, Math.round(percent / 100 * width));
        const bar = percent >= 100
            ? "=".repeat(width)
            : "=".repeat(filled) + ">" + " ".repeat(width - filled - 1);
        return `// [${bar}] ${percent}%`;
    }
    startProgressTimer() {
        if (this.progressTimer)
            return;
        this.lastTickAt = Date.now();
        this.progressTimer = setInterval(() => { void this.flushReadingProgress(false); }, 30_000);
    }
    stopProgressTimer() {
        if (this.progressTimer)
            clearInterval(this.progressTimer);
        this.progressTimer = undefined;
        this.pendingReadMs = 0;
        this.lastTickAt = 0;
    }
    // 上报当前位置与本次阅读秒数；定时器每 30 秒调用，翻页时同步位置。
    async flushReadingProgress(force) {
        if (!this.reading || !this.book || !this.chapters.length) {
            this.lastTickAt = Date.now();
            return;
        }
        this.startProgressTimer();
        const now = Date.now();
        const focused = this.visible && vscode.window.state.focused;
        if (this.lastTickAt) {
            const delta = now - this.lastTickAt;
            if (focused && delta > 0)
                this.pendingReadMs = Math.min(this.pendingReadMs + Math.min(delta, 5 * 60 * 1000), 10 * 60 * 1000);
        }
        this.lastTickAt = now;
        if (!focused && !force) {
            this.pendingReadMs = 0;
            return;
        }
        if (this.progressSending)
            return;
        if (!force && this.pendingReadMs < 1000)
            return;
        if (force && now - this.lastProgressSentAt < 2000)
            return;
        const chapter = this.chapters[this.chapterIndex];
        const percent = this.bookProgressPercent();
        const currentText = (this.fragments[this.fragmentIndex] || "").replace(/\uFFFC/g, "").trim();
        const chapterFraction = Math.min(1, (this.fragmentIndex + 1) / Math.max(1, this.fragments.length));
        const chapterWords = Math.max(0, Number(chapter.wordCount) || 0);
        const elapsedSeconds = Math.floor(this.pendingReadMs / 1000);
        const position = {
            bookId: this.book.bookId,
            chapterUid: chapter.chapterUid,
            chapterIdx: Number(chapter.chapterIdx ?? this.chapterIndex) || 0,
            chapterOffset: Math.floor(chapterFraction * (chapterWords || currentText.length)),
            progress: percent,
            summary: Array.from(currentText.replace(/\s+/g, " ")).slice(0, 20).join(""),
            elapsedSeconds
        };
        this.progressSending = true;
        this.lastProgressSentAt = Date.now();
        try {
            const accepted = await this.client.publishProgress?.(position) ?? false;
            if (accepted)
                this.pendingReadMs = Math.max(0, this.pendingReadMs - elapsedSeconds * 1000);
        }
        catch {
            // 进度上报失败不影响本地阅读。
        }
        finally {
            this.progressSending = false;
        }
    }
    currentPageLines() {
        return (this.fragments[this.fragmentIndex] || "").replace(/\uFFFC/g, "").split("\n");
    }
    highlightKey(bookId) {
        return `codeReader.highlights.${bookId}`;
    }
    getPageHighlights() {
        if (!this.book || !this.chapters.length)
            return [];
        const chapter = this.chapters[this.chapterIndex];
        const list = this.state.get(this.highlightKey(this.book.bookId));
        return Array.isArray(list) ? list.filter((item) => item && item.chapterUid === chapter.chapterUid) : [];
    }
    // 高亮按选中文本加前后文在当前页内匹配，排版变化后仍尽量找到原位置。
    locateHighlightRanges(highlight, lines) {
        const pageJoined = lines.join("");
        if (!highlight || !highlight.text || !pageJoined)
            return undefined;
        const before = String(highlight.before || "");
        const after = String(highlight.after || "");
        let bestIndex = -1;
        let bestScore = -1;
        let index = pageJoined.indexOf(highlight.text);
        while (index >= 0) {
            let score = 0;
            const prefix = pageJoined.slice(Math.max(0, index - before.length), index);
            for (let offset = 0; offset < Math.min(prefix.length, before.length); offset++)
                if (prefix[prefix.length - 1 - offset] === before[before.length - 1 - offset]) score++; else break;
            const suffix = pageJoined.slice(index + highlight.text.length, index + highlight.text.length + after.length);
            for (let offset = 0; offset < Math.min(suffix.length, after.length); offset++)
                if (suffix[offset] === after[offset]) score++; else break;
            if (score > bestScore) {
                bestScore = score;
                bestIndex = index;
            }
            index = pageJoined.indexOf(highlight.text, index + 1);
        }
        if (bestIndex < 0)
            return undefined;
        const start = offsetToLineCol(lines, bestIndex);
        const end = offsetToLineCol(lines, bestIndex + highlight.text.length);
        return { id: highlight.id, startLine: start.line, startCol: start.col, endLine: end.line, endCol: end.col };
    }
    getPageHighlightRanges(lines) {
        return this.getPageHighlights()
            .map((item) => this.locateHighlightRanges(item, lines))
            .filter(Boolean);
    }
    selectionText(lines, selection) {
        if (selection.startLine === selection.endLine)
            return lines[selection.startLine].slice(selection.startCol, selection.endCol);
        const parts = [lines[selection.startLine].slice(selection.startCol)];
        for (let line = selection.startLine + 1; line < selection.endLine; line++)
            parts.push(lines[line]);
        parts.push(lines[selection.endLine].slice(0, selection.endCol));
        return parts.join("\n");
    }
    async addHighlight(rawSelection) {
        if (!this.book || !this.chapters.length)
            return;
        const lines = this.currentPageLines();
        const selection = normalizeSelection(rawSelection, lines);
        if (!selection)
            return;
        const pageJoined = lines.join("");
        const startOffset = joinedOffset(lines, selection.startLine, selection.startCol);
        const endOffset = joinedOffset(lines, selection.endLine, selection.endCol);
        const text = pageJoined.slice(startOffset, endOffset);
        if (!text.trim())
            return;
        const before = pageJoined.slice(Math.max(0, startOffset - 32), startOffset);
        const after = pageJoined.slice(endOffset, endOffset + 32);
        const key = this.highlightKey(this.book.bookId);
        const stored = this.state.get(key);
        const list = Array.isArray(stored) ? stored.slice() : [];
        const chapter = this.chapters[this.chapterIndex];
        const duplicate = list.find((item) => item.chapterUid === chapter.chapterUid && item.text === text && item.before === before && item.after === after);
        if (!duplicate) {
            list.push({
                id: `h_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                chapterUid: chapter.chapterUid,
                text,
                before,
                after,
                createdAt: Date.now()
            });
            await this.state.update(key, list);
        }
        this.onPageChange?.(this.getPageState());
    }
    async removeHighlight(highlightId) {
        if (!this.book || !highlightId)
            return;
        const key = this.highlightKey(this.book.bookId);
        const stored = this.state.get(key);
        const list = Array.isArray(stored) ? stored : [];
        const next = list.filter((item) => item.id !== highlightId);
        if (next.length === list.length)
            return;
        await this.state.update(key, next);
        this.onPageChange?.(this.getPageState());
    }
    // 取选区在当前章节的前后文，一起发给 AI 讨论。
    resolveDiscussionContext(rawSelection, highlightId) {
        if (!this.book || !this.chapters.length)
            return undefined;
        const chapter = this.chapters[this.chapterIndex];
        const lines = this.currentPageLines();
        const highlights = this.getPageHighlights();
        let highlight = highlightId ? highlights.find((item) => item.id === highlightId) : undefined;
        let selection = normalizeSelection(rawSelection, lines);
        if (!selection && highlight) {
            const range = this.locateHighlightRanges(highlight, lines);
            if (range) {
                selection = normalizeSelection({
                    startLine: range.startLine, startCol: range.startCol, endLine: range.endLine, endCol: range.endCol
                }, lines);
            }
        }
        if (!selection)
            return undefined;
        const selectedText = this.selectionText(lines, selection).trim();
        if (!selectedText)
            return undefined;
        const fragments = this.fragments.map((fragment) => fragment.replace(/\uFFFC/g, ""));
        const chapterText = fragments.join("\n");
        const pageStart = fragments.slice(0, this.fragmentIndex).reduce((sum, item) => sum + item.length + 1, 0);
        const startIndex = pageStart + displayOffset(lines, selection.startLine, selection.startCol);
        const endIndex = pageStart + displayOffset(lines, selection.endLine, selection.endCol);
        return {
            bookTitle: this.book.title,
            chapterTitle: chapter.title,
            selectedText,
            before: chapterText.slice(Math.max(0, startIndex - AI_CONTEXT_CHARS), startIndex),
            after: chapterText.slice(endIndex, endIndex + AI_CONTEXT_CHARS),
            highlightId: highlight?.id
        };
    }
    buildAiPrompt(context) {
        return [
            `我正在读《${context.bookTitle}》，想和你讨论这本书的内容。以下是我的一段划线及前后文，请结合全书脉络帮我理解、分析并展开讨论；可以联网查作者、创作背景和相关章节。`,
            "",
            `【书名】${context.bookTitle}`,
            `【章节】${context.chapterTitle}`,
            "",
            "【划线前上下文】",
            context.before.trim() || "（无）",
            "",
            "【划线原文】",
            context.selectedText,
            "",
            "【划线后上下文】",
            context.after.trim() || "（无）",
            "",
            "我的问题："
        ].join("\n");
    }
    async handleSelectionAction(action, payload) {
        if (!this.book)
            return;
        if (action === "highlight") {
            await this.addHighlight(payload?.selection);
            return;
        }
        if (action === "unhighlight") {
            const id = payload?.highlightId || payload?.selection?.highlightId;
            if (id)
                await this.removeHighlight(id);
            return;
        }
        if (action === "discuss")
            await this.discussSelection(payload?.selection, payload?.highlightId);
    }
    // 把书名、章节和划线上下文整理成提示词复制到剪贴板，由用户粘贴到任意 AI 聊天。
    async discussSelection(selection, highlightId) {
        const context = this.resolveDiscussionContext(selection, highlightId);
        if (!context) {
            void vscode.window.showWarningMessage("没有识别到有效的划线内容");
            return;
        }
        try {
            await vscode.env.clipboard.writeText(this.buildAiPrompt(context));
            void vscode.window.showInformationMessage("讨论提示词已复制，粘贴到 AI 聊天窗口即可，并补上你想问的问题。");
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            void vscode.window.showErrorMessage(`复制到剪贴板失败：${message}`);
        }
    }
    // 假代码视图滚轮翻页入口。
    async flip(direction) {
        if (!this.reading)
            return;
        if (direction > 0)
            await this.next();
        else
            await this.previous();
    }
    providePageHover() {
        if (!this.reading || !this.book || !this.chapters.length)
            return undefined;
        const chapter = this.chapters[this.chapterIndex];
        const images = this.fragmentImages[this.fragmentIndex] || [];
        const markdown = new vscode.MarkdownString(`**《${this.book.title}》** · ${chapter.title} · \`${this.fragmentIndex + 1}/${this.fragments.length}\``);
        if (images.length)
            markdown.appendMarkdown(`\n\n---\n\n${images.map((url) => `![插图](${url})`).join("\n\n")}`);
        markdown.appendMarkdown(`\n\nCtrl+Alt+←/→ 或滚轮翻页 · Ctrl+Alt+B 隐藏`);
        markdown.isTrusted = true;
        return new vscode.Hover(markdown);
    }
    async start() {
        const cachedBook = this.state.get(this.lastBookDetailsKey());
        if (cachedBook?.bookId && cachedBook.title) {
            await this.openBook(cachedBook);
            return;
        }
        await this.pickBook();
    }
    async selectBook() {
        await this.pickBook();
    }
    async pickBook() {
        const limit = 20;
        let books = [];
        let cursor;
        let hasMore = false;
        let loaded = false;
        const loadPage = (force) => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: force ? "正在刷新书架…" : "正在读取书架…" }, () => this.client.getBookshelfPage(cursor, limit, force));
        while (true) {
            if (!loaded) {
                const page = await loadPage(false);
                books = page.items;
                cursor = page.nextCursor;
                hasMore = page.hasMore;
                loaded = true;
            }
            if (!books.length)
                throw new Error("书架是空的，请先在微信读书网页版添加或打开一本书");
            const currentBookId = this.book?.bookId || this.state.get(this.lastBookKey());
            const items = (0, bookshelfItems_1.buildBookshelfPickItems)(books, currentBookId, hasMore, false);
            const selected = await vscode.window.showQuickPick(items, {
                placeHolder: "选择要阅读的书籍",
                matchOnDescription: true,
                activeItems: items.find((item) => item.book?.bookId === currentBookId) ? [items.find((item) => item.book?.bookId === currentBookId)] : undefined
            });
            if (!selected)
                return;
            if (selected.refresh) {
                const previous = await this.client.getBookshelf().catch(() => books);
                cursor = undefined;
                const page = await loadPage(true);
                const refreshed = await this.client.getBookshelf().catch(() => page.items);
                vscode.window.showInformationMessage((0, bookshelfItems_1.bookshelfRefreshMessage)(previous, refreshed));
                books = page.items;
                cursor = page.nextCursor;
                hasMore = page.hasMore;
                continue;
            }
            if (selected.loadMore) {
                const page = await loadPage(false);
                const known = new Set(books.map((book) => book.bookId));
                books = [...books, ...page.items.filter((book) => !known.has(book.bookId))];
                cursor = page.nextCursor;
                hasMore = page.hasMore;
                continue;
            }
            if (selected.book) {
                await this.openBook(selected.book);
                return;
            }
        }
    }
    async selectChapter() {
        if (!this.book)
            return this.start();
        const items = this.chapters.map((chapter, index) => ({
            label: chapter.title,
            description: index === this.chapterIndex ? "当前章节" : "",
            index
        }));
        items.push({ label: "$(refresh) 刷新章节目录", description: "重新从服务获取目录", index: -1 });
        const selected = await vscode.window.showQuickPick(items, { placeHolder: `《${this.book.title}》目录`, matchOnDescription: true });
        if (!selected)
            return;
        if (selected.index < 0)
            await this.loadChapterList(true);
        else
            await this.loadChapter(selected.index);
    }
    async openBook(book) {
        this.book = book;
        this.statusItem.text = "$(loading~spin) 加载中…";
        this.statusItem.show();
        this.visible = true;
        await this.openDecoyEditor();
        await this.loadChapterList(false);
        const resume = await this.resolveResumePosition(book);
        this.chapterIndex = resume.chapterIndex;
        await this.loadChapter(this.chapterIndex, false, false, resume.fragmentIndex);
    }
    async loadChapterList(force) {
        if (!this.book)
            return;
        const version = 4;
        const cacheKey = `codeReader.chapters.v${version}.${this.book.bookId}`;
        const cached = force ? undefined : this.state.get(cacheKey);
        this.chapters = cached?.length ? cached : await this.client.getChapters(this.book.bookId, force);
        if (!this.chapters.length)
            throw new Error("这本书没有可读取章节");
        await this.state.update(cacheKey, this.chapters);
    }
    async resolveResumePosition(book) {
        const lastChapterUid = this.state.get(this.lastChapterKey(book.bookId));
        const savedIndex = lastChapterUid ? this.chapters.findIndex((chapter) => chapter.chapterUid === lastChapterUid) : -1;
        const progress = savedIndex < 0 ? await this.client.getProgress(book.bookId).catch(() => ({})) : {};
        const progressIndex = progress.chapterUid ? this.chapters.findIndex((chapter) => chapter.chapterUid === Number(progress.chapterUid)) : -1;
        const chapterIndex = savedIndex >= 0 ? savedIndex : progressIndex >= 0 ? progressIndex : 0;
        const chapter = this.chapters[chapterIndex];
        const fragmentIndex = savedIndex >= 0
            ? this.state.get(this.lastFragmentKey(book.bookId, chapter.chapterUid), 0)
            : 0;
        return { chapterIndex, fragmentIndex };
    }
    async next() {
        if (!this.reading)
            return this.start();
        if (this.fragmentIndex < this.fragments.length - 1) {
            this.fragmentIndex++;
            this.render();
        }
        else {
            await this.loadChapter(this.chapterIndex + 1);
        }
    }
    async previous() {
        if (!this.reading)
            return this.start();
        if (this.fragmentIndex > 0) {
            this.fragmentIndex--;
            this.render();
        }
        else {
            await this.loadChapter(this.chapterIndex - 1, true);
        }
    }
    async nextChapter() { await this.loadChapter(this.chapterIndex + 1); }
    async previousChapter() { await this.loadChapter(this.chapterIndex - 1, true); }
    async refresh() {
        if (!this.reading || !this.book)
            return this.start();
        await this.loadChapter(this.chapterIndex, false, true, this.fragmentIndex);
    }
    // 老板键：隐藏状态栏指示并关闭伪装文件标签页。
    async bossKey() {
        if (!this.visible) {
            this.visible = true;
            this.statusItem.show();
            this.startProgressTimer();
            await this.openDecoyEditor();
            return;
        }
        void this.flushReadingProgress(true);
        this.visible = false;
        this.statusItem.hide();
        this.stopProgressTimer();
        this.closeDecoyView?.();
    }
    async loadChapter(index, goToEnd = false, force = false, preferredFragment) {
        if (!this.book || index < 0 || index >= this.chapters.length)
            return;
        const chapter = this.chapters[index];
        const previousState = {
            chapterIndex: this.chapterIndex,
            fragments: this.fragments,
            fragmentIndex: this.fragmentIndex,
            chapterImages: this.chapterImages,
            fragmentImages: this.fragmentImages
        };
        try {
            const text = await this.client.getChapterText(this.book.bookId, chapter, force);
            await this.applyLoadedChapter(index, chapter, text, goToEnd, preferredFragment);
        }
        catch (error) {
            this.chapterIndex = previousState.chapterIndex;
            this.fragments = previousState.fragments;
            this.fragmentIndex = previousState.fragmentIndex;
            this.chapterImages = previousState.chapterImages;
            this.fragmentImages = previousState.fragmentImages;
            throw error;
        }
    }
    async applyLoadedChapter(index, chapter, text, goToEnd, preferredFragment) {
        this.chapterIndex = index;
        // 占位符数量与提取到的插图数量一致时才启用悬浮图片，避免错位。
        const markerCount = (text.match(/\uFFFC/g) || []).length;
        const images = this.client.getChapterImages?.(this.book.bookId, chapter) || [];
        this.chapterImages = Array.isArray(images) && images.length === markerCount ? images : [];
        const title = (0, chapterDisplay_1.formatChapterTitle)("weread", chapter.title, index);
        this.fragments = buildLineFragments(title, text, this.pageLines(), this.wrapWidth());
        if (!this.fragments.length)
            throw new Error("章节正文为空");
        this.fragmentImages = this.mapFragmentImages();
        this.fragmentIndex = preferredFragment === undefined
            ? (goToEnd ? this.fragments.length - 1 : 0)
            : Math.min(preferredFragment, this.fragments.length - 1);
        this.reading = true;
        await this.state.update(this.lastBookKey(), this.book.bookId);
        await this.state.update(this.lastBookDetailsKey(), this.book);
        await this.state.update(this.lastChapterKey(this.book.bookId), chapter.chapterUid);
        this.render();
        const upcoming = this.chapters.slice(index + 1, index + 3);
        if (upcoming.length && this.client.prefetchChapters)
            void this.client.prefetchChapters(this.book.bookId, upcoming);
    }
    // 正文占位符按顺序对应插图 URL，逐页统计占位符数量得到每页的插图切片。
    mapFragmentImages() {
        if (!this.chapterImages.length)
            return [];
        const result = [];
        let cursor = 0;
        for (const fragment of this.fragments) {
            const count = (fragment.match(/\uFFFC/g) || []).length;
            result.push(this.chapterImages.slice(cursor, cursor + count));
            cursor += count;
        }
        return result;
    }
    render() {
        if (!this.book)
            return;
        const chapter = this.chapters[this.chapterIndex];
        this.statusItem.text = `$(book-open) ${this.fragmentIndex + 1}/${this.fragments.length}`;
        this.statusItem.tooltip = `${this.book.title} · ${chapter.title}`;
        void this.state.update(this.lastFragmentKey(this.book.bookId, chapter.chapterUid), this.fragmentIndex);
        this.applyConfiguration();
        void this.updatePageBlock();
        this.onPageChange?.(this.getPageState());
        this.startProgressTimer();
        void this.flushReadingProgress(true);
    }
    async clearHistory() {
        await Promise.all(this.state.keys()
            .filter((key) => key.startsWith("codeReader."))
            .map((key) => this.state.update(key, undefined)));
        this.book = undefined;
        this.chapters = [];
        this.fragments = [];
        this.chapterIndex = 0;
        this.fragmentIndex = 0;
        this.chapterImages = [];
        this.fragmentImages = [];
        this.reading = false;
        this.visible = false;
        this.stopProgressTimer();
        this.statusItem.hide();
    }
    dispose() {
        this.stopProgressTimer();
        this.statusItem.dispose();
        this.hoverProvider?.dispose();
        this.scrollSubscription?.dispose();
        if (this.scrollTimer)
            clearTimeout(this.scrollTimer);
    }
}
exports.HoverReader = HoverReader;
//# sourceMappingURL=reader.js.map
