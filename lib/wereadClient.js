"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.WeReadClient = void 0;
const https = __importStar(require("node:https"));
const node_crypto = require("node:crypto");
const vscode = __importStar(require("vscode"));
const https_proxy_agent_1 = require("https-proxy-agent");
const codec_1 = require("./codec");
const renderedChapter_1 = require("./renderedChapter");
const wereadChapter_1 = require("./wereadChapter");
const wereadShelf_1 = require("./wereadShelf");
const httpRedirect_1 = require("./httpRedirect");
const SKILL_ENDPOINT = "https://i.weread.qq.com/api/agent/gateway";
const SECRET_API_KEY = "vscodeReading.providers.weread.apiKey";
const SECRET_SESSION = "vscodeReading.providers.weread.webSession";
const SECRET_READER_TOKEN = "vscodeReading.providers.weread.readerToken";
const LEGACY_SECRET_API_KEY = "vscodeWeread.apiKey";
const LEGACY_SECRET_SESSION = "vscodeWeread.webSession";
class IncompleteWeReadChapterError extends Error {
}
// 网页版阅读上报的 appId：UA 前 12 段长度取尾数，再拼字符串哈希。
function webAppId(userAgent) {
    const ua = String(userAgent || "");
    const prefix = [];
    let count = 0;
    for (const part of ua.split(/\s+/)) {
        if (!part)
            continue;
        count++;
        if (count > 12)
            break;
        prefix.push(String(part.length % 10));
    }
    let hash = 0;
    for (let index = 0; index < ua.length; index++)
        hash = (0x83 * hash + ua.charCodeAt(index)) & 0x7fffffff;
    return `wb${prefix.join("")}h${hash}`;
}
class WeReadClient {
    secrets;
    output;
    // Cache chapters read or prefetched during the current extension process.
    chapterCache = new Map();
    browserReads = new Set();
    chapterRequests = new Map();
    readerStateCache = new Map();
    bookshelfCache;
    bookshelfGeneration = 0;
    sessionCache;
    readerTokenCache;
    sessionWriteTimer;
    sessionRenewal;
    progressEnteredBooks = new Set();
    directAgent = new https.Agent({ keepAlive: true, maxSockets: 6, maxFreeSockets: 2, timeout: 30_000 });
    cachedProxyUrl = "";
    cachedProxyAgent;
    dataGeneration = 0;
    constructor(secrets, output) {
        this.secrets = secrets;
        this.output = output;
    }
    setApiKey(value) { return this.secrets.store(SECRET_API_KEY, value); }
    async getApiKey() {
        return this.getAndMigrateSecret(SECRET_API_KEY, LEGACY_SECRET_API_KEY);
    }
    async setReaderToken(value) {
        this.readerTokenCache = value;
        await this.secrets.store(SECRET_READER_TOKEN, value);
    }
    async getReaderToken() {
        if (this.readerTokenCache)
            return this.readerTokenCache;
        return this.readerTokenCache = await this.secrets.get(SECRET_READER_TOKEN);
    }
    async setSession(value) {
        this.sessionCache = value;
        this.progressEnteredBooks.clear();
        await this.secrets.store(SECRET_SESSION, JSON.stringify(value));
    }
    async getSession() {
        if (this.sessionCache)
            return this.sessionCache;
        const value = await this.getAndMigrateSecret(SECRET_SESSION, LEGACY_SECRET_SESSION);
        if (!value)
            return undefined;
        try {
            return this.sessionCache = JSON.parse(value);
        }
        catch {
            return undefined;
        }
    }
    async clear() {
        this.dataGeneration++;
        for (const controller of this.browserReads)
            controller.abort();
        this.browserReads.clear();
        if (this.sessionWriteTimer)
            clearTimeout(this.sessionWriteTimer);
        this.sessionWriteTimer = undefined;
        this.sessionRenewal = undefined;
        this.sessionCache = undefined;
        this.readerTokenCache = undefined;
        this.progressEnteredBooks.clear();
        this.readerStateCache.clear();
        this.bookshelfGeneration++;
        this.bookshelfCache = undefined;
        this.chapterRequests.clear();
        await Promise.all([
            this.secrets.delete(SECRET_API_KEY),
            this.secrets.delete(SECRET_SESSION),
            this.secrets.delete(SECRET_READER_TOKEN),
            this.secrets.delete(LEGACY_SECRET_API_KEY),
            this.secrets.delete(LEGACY_SECRET_SESSION)
        ]);
        this.clearChapterCache();
    }
    clearChapterCache() { this.chapterCache.clear(); }
    async dispose() {
        for (const controller of this.browserReads)
            controller.abort();
        this.browserReads.clear();
        await this.flushSessionWrite();
        this.directAgent.destroy();
        this.cachedProxyAgent?.destroy();
    }
    async getAndMigrateSecret(currentKey, legacyKey) {
        const current = await this.secrets.get(currentKey);
        if (current)
            return current;
        const legacy = await this.secrets.get(legacyKey);
        if (!legacy)
            return undefined;
        await this.secrets.store(currentKey, legacy);
        await this.secrets.delete(legacyKey);
        return legacy;
    }
    async getBookshelf() {
        if (this.bookshelfCache)
            return this.bookshelfCache;
        return this.syncBookshelf();
    }
    async syncBookshelf(force = false) {
        if (!force && this.bookshelfCache) {
            return this.bookshelfCache;
        }
        const generation = ++this.bookshelfGeneration;
        const dataGeneration = this.dataGeneration;
        const session = await this.getSession();
        let books;
        if (session) {
            try {
                books = await this.fetchWebBookshelf(session, dataGeneration);
            }
            catch (error) {
                if (!this.isAuthFailure(error) || !await this.renewSessionOnce(dataGeneration))
                    throw error;
                books = await this.fetchWebBookshelf(await this.requireSession(), dataGeneration);
            }
        }
        else {
            books = await this.fetchSkillBookshelf();
        }
        this.assertCurrentGeneration(dataGeneration);
        if (generation === this.bookshelfGeneration) {
            this.bookshelfCache = books;
        }
        return books;
    }
    async fetchSkillBookshelf() {
        return (0, wereadShelf_1.extractWeReadShelfBooks)(await this.callSkill("/shelf/sync", {}));
    }
    async fetchWebBookshelf(session, generation) {
        const vid = (0, wereadShelf_1.parseWeReadVid)(session.cookie);
        if (!vid)
            throw new Error("网页登录态缺少账号信息，请重新登录微信读书");
        const url = new URL("https://weread.qq.com/web/shelf/sync");
        url.searchParams.set("userVid", vid);
        url.searchParams.set("synckey", "0");
        const response = await this.request("GET", url.toString(), this.webHeaders(session, {
            Referer: "https://weread.qq.com/", "Cache-Control": "no-cache"
        }));
        await this.updateCookies(session, response.headers, generation);
        let payload;
        try {
            payload = JSON.parse(response.body);
        }
        catch {
            throw new Error("微信读书书架返回无效，请重新登录后刷新书架");
        }
        if (response.statusCode >= 400 || payload?.errCode || payload?.errcode || !Array.isArray(payload?.books)) {
            const code = payload?.errcode ?? payload?.errCode;
            throw new Error(`微信读书完整书架请求失败（HTTP ${response.statusCode}${code ? `，errcode ${code}` : ""}），请重新登录后重试`);
        }
        url.searchParams.set("onlyBookid", "1");
        const indexResponse = await this.request("GET", url.toString(), this.webHeaders(session, {
            Referer: "https://weread.qq.com/", "Cache-Control": "no-cache"
        }));
        await this.updateCookies(session, indexResponse.headers, generation);
        let indexPayload;
        try {
            indexPayload = JSON.parse(indexResponse.body);
        }
        catch {
            throw new Error("微信读书书架排序获取失败，请重新刷新书架");
        }
        if (indexResponse.statusCode >= 400 || indexPayload?.errCode || indexPayload?.errcode || !Array.isArray(indexPayload?.bookIds)) {
            const code = indexPayload?.errcode ?? indexPayload?.errCode;
            throw new Error(`微信读书书架排序获取失败${code ? `（errcode ${code}）` : ""}，请刷新书架重试`);
        }
        return (0, wereadShelf_1.extractWeReadShelfBooks)({ ...payload, bookIds: indexPayload.bookIds });
    }
    async getBookshelfPage(cursor, limit = 20, force = false) {
        const books = force ? await this.syncBookshelf(true) : await this.getBookshelf();
        const offset = Math.max(0, Number(cursor || 0) || 0);
        const items = books.slice(offset, offset + limit);
        const hasMore = offset + items.length < books.length;
        return { items, hasMore, nextCursor: hasMore ? String(offset + items.length) : undefined };
    }
    async getChapters(bookId, _force = false) {
        const payload = await this.callSkill("/book/chapterinfo", { bookId });
        return (Array.isArray(payload.chapters) ? payload.chapters : []).map((chapter, index) => ({
            chapterUid: Number(chapter.chapterUid || 0),
            chapterIdx: Number(chapter.chapterIdx ?? index),
            title: String(chapter.title || `第 ${index + 1} 章`),
            wordCount: Number(chapter.wordCount || 0),
            paid: chapter.paid,
            price: chapter.price
        })).filter((chapter) => chapter.chapterUid > 0);
    }
    async getProgress(bookId) {
        const payload = await this.callSkill("/book/getprogress", { bookId });
        return payload.book || payload;
    }
    async getChapterText(bookId, chapter, force = false) {
        const key = `${bookId}:${chapter.chapterUid}`;
        if (!force) {
            const pending = this.chapterRequests.get(key);
            if (pending)
                return pending;
        }
        const request = this.loadChapterText(bookId, chapter, force);
        if (!force)
            this.chapterRequests.set(key, request);
        try {
            return await request;
        }
        finally {
            if (this.chapterRequests.get(key) === request)
                this.chapterRequests.delete(key);
        }
    }
    getChapterImages(bookId, chapter) {
        return this.chapterCache.get(`${bookId}:${chapter.chapterUid}`)?.images || [];
    }
    async loadChapterText(bookId, chapter, force) {
        const started = Date.now();
        const generation = this.dataGeneration;
        const key = `${bookId}:${chapter.chapterUid}`;
        if (!force && this.chapterCache.has(key)) {
            this.trace("chapter memory-cache", started);
            return this.chapterCache.get(key).text;
        }
        const session = await this.requireSession();
        try {
            const result = await this.readChapterWithStateRetry(session, bookId, chapter, generation, started);
            this.assertCurrentGeneration(generation);
            this.chapterCache.set(key, result);
            this.trace("chapter", started);
            return result.text;
        }
        catch (error) {
            this.readerStateCache.delete(bookId);
            if (!this.isAuthFailure(error) || !await this.renewSessionOnce(generation))
                throw error;
            try {
                const result = await this.readChapterWithStateRetry(await this.requireSession(), bookId, chapter, generation, started);
                this.assertCurrentGeneration(generation);
                this.chapterCache.set(key, result);
                this.trace("chapter after renewal", started);
                return result.text;
            }
            catch (retryError) {
                this.readerStateCache.delete(bookId);
                throw retryError;
            }
        }
    }
    async prefetchChapters(bookId, chapters) {
        for (const chapter of chapters.slice(0, 2)) {
            const key = `${bookId}:${chapter.chapterUid}`;
            if (this.chapterCache.has(key) || this.chapterRequests.has(key))
                continue;
            const request = this.loadChapterText(bookId, chapter, false);
            this.chapterRequests.set(key, request);
            try {
                await request;
            }
            catch { /* Background prefetch is intentionally silent. */ }
            finally {
                if (this.chapterRequests.get(key) === request)
                    this.chapterRequests.delete(key);
            }
        }
    }
    async getReaderState(session, bookId, chapterUid, generation, force = false) {
        const started = Date.now();
        const cached = this.readerStateCache.get(bookId);
        if (!force && cached && cached.expiresAt > Date.now()) {
            this.trace("ReaderState cache", started);
            return { state: cached.state, cached: true };
        }
        const state = await this.fetchReaderState(session, bookId, chapterUid, generation);
        this.readerStateCache.set(bookId, { state, expiresAt: Date.now() + 5 * 60 * 1000 });
        this.trace("ReaderState network", started);
        return { state, cached: false };
    }
    trace(operation, started) {
        if (!this.output || !vscode.workspace.getConfiguration("vscodeReading").get("performanceLogging", false))
            return;
        this.output.appendLine(`[${new Date().toISOString()}] 微信读书 ${operation}: ${Date.now() - started}ms`);
    }
    async fetchCompleteChapter(session, state, bookId, chapter, generation) {
        const normal = await this.fetchChapter(session, state, bookId, chapter, false, generation);
        const best = await this.chooseBetterChapterText(session, state, bookId, chapter, normal, generation);
        if (this.looksTruncated(best.text, chapter)) {
            throw new IncompleteWeReadChapterError(`《${chapter.title}》只返回了 ${best.text.length} 字，目录标记约 ${chapter.wordCount} 字。正文可能未完整加载或目录字数不一致。请先在微信读书网页版确认该章节可完整阅读，再刷新当前章节；若网页版提示登录失效，请重新登录。`);
        }
        return this.repairRenderedTextIfNeeded(session, bookId, chapter, best);
    }
    async readChapterWithStateRetry(session, bookId, chapter, generation, started) {
        const stateResult = await this.getReaderState(session, bookId, chapter.chapterUid, generation);
        try {
            return await this.fetchCompleteChapter(session, stateResult.state, bookId, chapter, generation);
        }
        catch (error) {
            if (this.isAccessDenied(error) && !stateResult.cached)
                throw error;
            this.assertCurrentGeneration(generation);
            const refreshed = await this.getReaderState(session, bookId, chapter.chapterUid, generation, true);
            try {
                const text = await this.fetchCompleteChapter(session, refreshed.state, bookId, chapter, generation);
                this.trace("chapter after state refresh", started);
                return text;
            }
            catch (retryError) {
                if (!(retryError instanceof IncompleteWeReadChapterError))
                    throw retryError;
                const text = await this.readBrowserChapter(session, bookId, chapter, generation);
                this.trace("chapter browser fallback", started);
                return text;
            }
        }
    }
    async readBrowserChapter(session, bookId, chapter, generation) {
        this.assertCurrentGeneration(generation);
        let text;
        const controller = new AbortController();
        this.browserReads.add(controller);
        const images = [];
        try {
            const minimumLength = !chapter.wordCount || chapter.wordCount < 300
                ? 1 : Math.min(500, Math.floor(chapter.wordCount * 0.2));
            const text = (0, codec_1.normalizeText)(await (0, renderedChapter_1.readRenderedChapter)(session, this.readerUrl(bookId, chapter.chapterUid), {
                minimumLength, signal: controller.signal, collectImages: images
            }));
            this.assertCurrentGeneration(generation);
            if (!text || text.includes("\uFFFD") || this.looksTruncated(text, chapter)) {
                throw new Error(`《${chapter.title}》在浏览器中仍未取得完整正文，请在微信读书网页版打开该章节确认后重试`);
            }
            return { text, images };
        }
        catch {
            this.assertCurrentGeneration(generation);
            throw new Error("微信读书浏览器正文加载失败，请确认已安装 Chrome，并在网页版打开目标章节后重试");
        }
        finally {
            this.browserReads.delete(controller);
        }
    }
    async chooseBetterChapterText(session, state, bookId, chapter, normal, generation) {
        if (!this.looksTruncated(normal.text, chapter))
            return normal;
        // 文本过短时尝试 HTML 正文；仍使用同一登录态并由服务端校验权限。
        const alternate = await this.fetchChapter(session, state, bookId, chapter, true, generation).catch((error) => {
            this.assertCurrentGeneration(generation);
            if (this.isAccessDenied(error))
                throw error;
            return { text: "", images: [] };
        });
        return alternate.text.length > normal.text.length ? alternate : normal;
    }
    async repairRenderedTextIfNeeded(session, bookId, chapter, best) {
        if (!best.text.includes("\uFFFD"))
            return best;
        const images = [];
        const rendered = (0, codec_1.normalizeText)(await (0, renderedChapter_1.readRenderedChapter)(session, this.readerUrl(bookId, chapter.chapterUid), { collectImages: images }));
        if (!rendered || rendered.includes("\uFFFD") || rendered.length < best.text.length * 0.6)
            return best;
        return { text: rendered, images };
    }
    looksTruncated(text, chapter) {
        if (!chapter.wordCount || chapter.wordCount < 300)
            return false;
        const visibleLength = text.replace(/\s/g, "").length;
        return visibleLength < Math.min(500, Math.floor(chapter.wordCount * 0.2));
    }
    async callSkill(apiName, params) {
        const apiKey = await this.getApiKey();
        if (!apiKey)
            throw new Error("尚未配置微信读书 API Key");
        const body = JSON.stringify((0, wereadChapter_1.buildWeReadSkillRequest)(apiName, params));
        const response = await this.request("POST", SKILL_ENDPOINT, {
            Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(body))
        }, body);
        const payload = JSON.parse(response.body || "{}");
        if (response.statusCode >= 400 || payload.errcode)
            throw new Error(`Skill 服务请求失败（HTTP ${response.statusCode}）`);
        // upgrade_info 是升级提示，不影响同一响应中的业务数据。
        return payload;
    }
    async requireSession() {
        const session = await this.getSession();
        if (!session)
            throw new Error("尚未配置微信读书网页登录态");
        return session;
    }
    async fetchReaderState(session, bookId, chapterUid, generation) {
        const response = await this.request("GET", this.readerUrl(bookId, chapterUid), this.webHeaders(session, {
            Referer: "https://weread.qq.com/", Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
        }));
        await this.updateCookies(session, response.headers, generation);
        const match = response.body.match(/window\.__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\})\s*;\s*\(function/);
        if (!match?.[1])
            throw new Error("网页登录态无效或书籍不可读，请重新配置 Cookie");
        const reader = JSON.parse(match[1]).reader || {};
        return {
            psvts: String(reader.psvts || ""),
            pclts: String(reader.pclts || ""),
            token: String(reader.token || await this.getReaderToken() || ""),
            contentMode: reader.bookInfo?.format === "epub" ? "html" : "text"
        };
    }
    async fetchChapter(session, state, bookId, chapter, preferHtml, generation) {
        // EPUB 按网页版流程直接读取 HTML，正文请求不能设置样式标记。
        const result = await (0, wereadChapter_1.fetchWeReadChapterShards)((endpoint) => this.postContent(session, state, bookId, chapter.chapterUid, endpoint, false, generation), preferHtml || state.contentMode === "html");
        const images = [];
        const decoded = (0, codec_1.decodeContentShards)(...result.shards);
        // HTML 正文分支按顺序提取 <img> 插图 URL，文本分支没有插图信息。
        const text = (0, codec_1.normalizeText)(result.mode === "html" ? (0, codec_1.htmlToText)(decoded, images) : decoded);
        return { text, images };
    }
    async postContent(session, state, bookId, chapterUid, endpoint, style, generation) {
        const body = JSON.stringify(this.contentParams(bookId, chapterUid, state.psvts, style));
        const response = await this.request("POST", `https://weread.qq.com${endpoint}`, this.webHeaders(session, {
            Referer: this.readerUrl(bookId, chapterUid), "Content-Type": "application/json;charset=UTF-8", "Content-Length": String(Buffer.byteLength(body))
        }), body);
        await this.updateCookies(session, response.headers, generation);
        if (response.statusCode >= 400) {
            throw new Error(`章节请求失败（HTTP ${response.statusCode}）`);
        }
        if (response.body.trimStart().startsWith("<")) {
            throw new Error("微信读书登录已失效（章节接口返回网页）");
        }
        if (response.body.trimStart().startsWith("{")) {
            let payload;
            try {
                payload = JSON.parse(response.body);
            }
            catch {
                payload = undefined;
            }
            const code = payload?.errcode ?? payload?.errCode;
            if (code !== undefined && code !== 0) {
                throw new Error(code === -2012 || code === -2041
                    ? `微信读书登录已失效（errcode ${code}）`
                    : `章节请求失败（errcode ${code}）`);
            }
        }
        // 空响应不是权限结论，允许上层刷新阅读状态后有界重试。
        if (!response.body.trim() || response.body.trim() === "{}") {
            throw new Error(`章节正文接口返回空响应（${endpoint}），请刷新当前章节后重试`);
        }
        return response.body;
    }
    async renewSession(session, generation) {
        const body = JSON.stringify({ rq: "%2Fweb%2Fbook%2Fread", ql: false });
        const response = await this.request("POST", "https://weread.qq.com/web/login/renewal", this.webHeaders(session, {
            Referer: "https://weread.qq.com/", "Content-Type": "application/json;charset=UTF-8", "Content-Length": String(Buffer.byteLength(body))
        }), body);
        if (response.statusCode >= 400)
            return false;
        let payload = {};
        try {
            payload = JSON.parse(response.body || "{}");
        }
        catch {
            payload = {};
        }
        if (payload.succ === 0 || payload.errcode || payload.errCode)
            return false;
        await this.updateCookies(session, response.headers, generation);
        for (const [name, value] of Object.entries(response.headers)) {
            const lower = name.toLowerCase();
            if (!/^x-wrpa-\d+$/.test(lower) && lower !== "x-wr-ticket")
                continue;
            const header = Array.isArray(value) ? value[value.length - 1] : value;
            if (!header)
                continue;
            session.protectedHeaders = { ...(session.protectedHeaders || {}), [lower]: String(header) };
        }
        this.assertCurrentGeneration(generation);
        this.sessionCache = session;
        await this.flushSessionWrite();
        return true;
    }
    async renewSessionOnce(generation) {
        if (this.sessionRenewal)
            return this.sessionRenewal;
        let task;
        task = (async () => {
            try {
                const session = await this.getSession();
                if (!session)
                    return false;
                return await this.renewSession(session, generation);
            }
            catch {
                return false;
            }
            finally {
                if (this.sessionRenewal === task)
                    this.sessionRenewal = undefined;
            }
        })();
        this.sessionRenewal = task;
        return task;
    }
    // 后台定时续期：扩展打开期间保持 wr_skey 不过期。
    async keepSessionAlive() {
        const session = await this.getSession();
        if (!session)
            return;
        await this.renewSessionOnce(this.dataGeneration);
    }
    // 阅读上报：携带位置与本次阅读秒数，服务端据此同步进度并累计阅读时长。
    async publishProgress(position) {
        if (!position || !position.bookId || !position.chapterUid)
            return false;
        try {
            const generation = this.dataGeneration;
            const session = await this.requireSession();
            try {
                return await this.postProgress(session, position, generation);
            }
            catch (error) {
                if (!this.isAuthFailure(error) || !await this.renewSessionOnce(generation))
                    return false;
                return await this.postProgress(await this.requireSession(), position, generation);
            }
        }
        catch {
            return false;
        }
    }
    async postProgress(session, position, generation) {
        const stateResult = await this.getReaderState(session, position.bookId, position.chapterUid, generation);
        if (!this.progressEnteredBooks.has(position.bookId)) {
            const enterPayload = this.buildProgressPayload(session, stateResult.state, position, false);
            const enterAccepted = await this.postProgressPayload(session, position, enterPayload, generation);
            if (enterAccepted)
                this.progressEnteredBooks.add(position.bookId);
        }
        const reportPayload = this.buildProgressPayload(session, stateResult.state, position, true);
        return this.postProgressPayload(session, position, reportPayload, generation);
    }
    buildProgressPayload(session, state, position, isReport) {
        const now = Math.floor(Date.now() / 1000);
        const summary = String(position.summary || "").replace(/\s+/g, " ").trim();
        const params = {
            appId: webAppId(session.userAgent),
            b: (0, codec_1.encodeWeReadValue)(position.bookId),
            c: (0, codec_1.encodeWeReadValue)(position.chapterUid || 0),
            ci: Math.max(0, Math.floor(Number(position.chapterIdx) || 0)),
            co: Math.max(0, Math.floor(Number(position.chapterOffset) || 0)),
            sm: Array.from(summary).slice(0, 20).join(""),
            pr: Math.max(0, Math.min(100, Math.floor(Number(position.progress) || 0))),
            ct: now,
            ps: state.psvts || "",
            pc: state.pclts && state.pclts !== "0" ? state.pclts : (0, codec_1.encodeWeReadValue)(now)
        };
        if (isReport) {
            const timestamp = now * 1000 + Math.floor(Math.random() * 1000);
            const random = Math.floor(Math.random() * 1000);
            params.rt = Math.max(0, Math.floor(Number(position.elapsedSeconds) || 0));
            params.ts = timestamp;
            params.rn = random;
            params.sg = node_crypto.createHash("sha256").update(`${timestamp}${random}${state.token || ""}`, "utf8").digest("hex");
        }
        const query = Object.keys(params).sort().map((key) => `${key}=${encodeURIComponent(String(params[key]))}`).join("&");
        params.s = (0, codec_1.signQuery)(query);
        return params;
    }
    async postProgressPayload(session, position, payload, generation) {
        const body = JSON.stringify(payload);
        const response = await this.request("POST", "https://weread.qq.com/web/book/read", this.webHeaders(session, {
            Referer: this.readerUrl(position.bookId, position.chapterUid), "Content-Type": "application/json;charset=UTF-8", "Content-Length": String(Buffer.byteLength(body))
        }), body);
        await this.updateCookies(session, response.headers, generation);
        if (response.statusCode >= 400)
            throw new Error(`阅读进度上报失败（HTTP ${response.statusCode}）`);
        let result;
        try {
            result = JSON.parse(response.body || "{}");
        }
        catch {
            return false;
        }
        const code = result?.errcode ?? result?.errCode ?? result?.errorCode;
        if (code !== undefined && code !== 0)
            throw new Error(`阅读进度上报失败（errcode ${code}）`);
        return result?.succ === true || Number(result?.succ) === 1 || result?.synckey !== undefined;
    }
    readerUrl(bookId, chapterUid) {
        return `https://weread.qq.com/web/reader/${(0, codec_1.encodeWeReadValue)(bookId)}k${(0, codec_1.encodeWeReadValue)(chapterUid)}`;
    }
    contentParams(bookId, chapterUid, psvts, style) {
        let timestamp = Math.floor(Date.now() / 1000);
        if ((0, codec_1.encodeWeReadValue)(timestamp) === psvts)
            timestamp++;
        const random = Math.floor(Math.random() * 10000);
        const params = {
            b: (0, codec_1.encodeWeReadValue)(bookId), c: (0, codec_1.encodeWeReadValue)(chapterUid), r: String(random * random), ct: String(timestamp),
            ps: psvts, pc: (0, codec_1.encodeWeReadValue)(timestamp), sc: 1, prevChapter: false, st: style ? 1 : 0
        };
        const query = Object.keys(params).sort().map((key) => `${key}=${encodeURIComponent(String(params[key]))}`).join("&");
        params.s = (0, codec_1.signQuery)(query);
        return params;
    }
    webHeaders(session, extra) {
        return { Accept: "application/json, text/plain, */*", "User-Agent": session.userAgent, Cookie: session.cookie,
            Origin: session.origin, Referer: session.referer, "X-Requested-With": "XMLHttpRequest", ...(session.protectedHeaders || {}), ...extra };
    }
    isAccessDenied(error) {
        return error instanceof Error && /章节不可读|无权限|HTTP\s+(401|403)/i.test(error.message);
    }
    isAuthFailure(error) {
        return error instanceof Error && /登录(?:态)?(?:已)?(?:失效|无效|超时)|重新登录|errcode\s*-(?:2012|2041)|-2012|-2041|HTTP\s+(401|403)|章节不可读|无权限/i.test(error.message);
    }
    assertCurrentGeneration(generation) {
        if (generation !== this.dataGeneration)
            throw new Error("操作已取消，登录信息已清除");
    }
    async updateCookies(session, headers, generation) {
        this.assertCurrentGeneration(generation);
        const additions = headers["set-cookie"];
        if (!additions)
            return;
        const values = new Map();
        for (const part of session.cookie.split(";")) {
            const index = part.indexOf("=");
            if (index > 0)
                values.set(part.slice(0, index).trim(), part.slice(index + 1));
        }
        for (const item of typeof additions === "string" ? [additions] : additions) {
            const pair = item.split(";", 1)[0];
            const index = pair.indexOf("=");
            if (index > 0)
                values.set(pair.slice(0, index), pair.slice(index + 1));
        }
        session.cookie = [...values].map(([name, value]) => `${name}=${value}`).join("; ");
        this.assertCurrentGeneration(generation);
        this.sessionCache = session;
        this.scheduleSessionWrite();
        if (generation !== this.dataGeneration) {
            await this.secrets.delete(SECRET_SESSION);
            this.assertCurrentGeneration(generation);
        }
    }
    scheduleSessionWrite() {
        if (this.sessionWriteTimer)
            clearTimeout(this.sessionWriteTimer);
        this.sessionWriteTimer = setTimeout(() => { void this.flushSessionWrite(); }, 1_000);
    }
    async flushSessionWrite() {
        if (this.sessionWriteTimer)
            clearTimeout(this.sessionWriteTimer);
        this.sessionWriteTimer = undefined;
        if (this.sessionCache)
            await this.secrets.store(SECRET_SESSION, JSON.stringify(this.sessionCache));
    }
    request(method, requestUrl, headers, body, redirectCount = 0, retryCount = 0) {
        return new Promise((resolve, reject) => {
            const request = https.request(requestUrl, { method, headers, timeout: 15_000, agent: this.proxyAgent() || this.directAgent }, (response) => {
                const chunks = [];
                response.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
                response.on("end", () => {
                    const statusCode = response.statusCode || 0;
                    const location = response.headers.location;
                    if (location && statusCode >= 300 && statusCode < 400 && redirectCount < 5) {
                        let redirected;
                        try {
                            redirected = (0, httpRedirect_1.resolveSafeRedirect)(requestUrl, location);
                        }
                        catch (error) {
                            reject(error);
                            return;
                        }
                        const nextMethod = statusCode === 303 ? "GET" : method;
                        void this.request(nextMethod, redirected, headers, nextMethod === "GET" ? undefined : body, redirectCount + 1, 0).then(resolve, reject);
                        return;
                    }
                    resolve({ statusCode, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") });
                });
            });
            request.on("timeout", () => request.destroy(new Error("微信读书请求超时")));
            request.on("error", (error) => {
                if (retryCount < 2 && this.isRetryableNetworkError(error)) {
                    const delay = retryCount === 0 ? 300 : 900;
                    setTimeout(() => {
                        void this.request(method, requestUrl, headers, body, redirectCount, retryCount + 1).then(resolve, reject);
                    }, delay);
                    return;
                }
                const host = new URL(requestUrl).hostname;
                const code = error.code ? `，${error.code}` : "";
                reject(new Error(`无法连接 ${host}${code}。请检查网络或代理设置后重试`));
            });
            if (body)
                request.write(body);
            request.end();
        });
    }
    proxyAgent() {
        const extensionProxy = vscode.workspace.getConfiguration("vscodeReading").get("proxy", "").trim();
        const vscodeProxy = vscode.workspace.getConfiguration("http").get("proxy", "").trim();
        const proxy = extensionProxy || vscodeProxy;
        if (!proxy) {
            this.cachedProxyUrl = "";
            this.cachedProxyAgent = undefined;
            return undefined;
        }
        if (this.cachedProxyAgent && this.cachedProxyUrl === proxy)
            return this.cachedProxyAgent;
        try {
            this.cachedProxyAgent?.destroy();
            this.cachedProxyUrl = proxy;
            return this.cachedProxyAgent = new https_proxy_agent_1.HttpsProxyAgent(proxy);
        }
        catch {
            throw new Error("代理地址格式无效，请检查 vscodeReading.proxy 或 VS Code http.proxy 设置");
        }
    }
    isRetryableNetworkError(error) {
        return new Set(["ECONNRESET", "ETIMEDOUT", "EPIPE", "ECONNREFUSED", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]).has(error.code || "")
            || /TLS connection|socket disconnected|socket hang up|请求超时/i.test(error.message);
    }
}
exports.WeReadClient = WeReadClient;
//# sourceMappingURL=wereadClient.js.map