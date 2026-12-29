"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.readRenderedChapter = readRenderedChapter;
exports.withTimeout = withTimeout;
const playwright_core_1 = require("playwright-core");
const codec_1 = require("./codec");
const RENDERED_CHAPTER_TIMEOUT_MS = 35_000;
async function readRenderedChapter(session, readerUrl, options = {}) {
    let browser;
    let context;
    let timer;
    let expired = false;
    let cancel;
    const minimumLength = options.minimumLength ?? 1;
    const emitImages = (list) => {
        if (!options.collectImages)
            return;
        options.collectImages.length = 0;
        for (const url of list || [])
            options.collectImages.push(url);
    };
    const target = new URL(readerUrl).pathname.split("/").pop().split("k");
    const checkActive = () => {
        if (expired)
            throw new Error("微信读书渲染正文读取超时");
    };
    const close = async () => {
        await withTimeout(Promise.resolve(context?.close()).catch(() => undefined), 1_500, "关闭阅读页面").catch(() => undefined);
        await withTimeout(Promise.resolve(browser?.close()).catch(() => undefined), 1_500, "关闭阅读浏览器").catch(() => undefined);
    };
    try {
        if (options.signal?.aborted)
            throw new Error("操作已取消");
        const operation = (async () => {
            browser = await launchChrome();
            if (expired) {
                await close();
                checkActive();
            }
            context = await browser.newContext({ userAgent: session.userAgent });
            if (expired) {
                await close();
                checkActive();
            }
            await context.addCookies(parseCookies(session.cookie));
            checkActive();
            const page = await context.newPage();
            checkActive();
            const shards = new Map();
            // 让官方页面生成当前请求的授权头，不重放登录时捕获的授权头。
            page.on("response", async (response) => {
                try {
                    const url = new URL(response.url());
                    const endpoint = url.pathname.match(/^\/web\/book\/chapter\/([te]_[013])$/)?.[1];
                    if (url.origin !== "https://weread.qq.com" || !endpoint || response.status() !== 200)
                        return;
                    const params = response.request().postDataJSON();
                    // 排除样式、预加载的其他章节以及其他书籍的响应。
                    if (params?.b !== target[0] || params?.c !== target[1] || Number(params.st || 0) !== 0)
                        return;
                    const body = await response.text();
                    if (!expired)
                        shards.set(endpoint, body);
                }
                catch { /* 页面关闭或非正文响应不影响其他分片。 */ }
            });
            await page.goto(readerUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
            let best = "";
            let bestImages = [];
            const started = Date.now();
            while (Date.now() - started < 20_000) {
                checkActive();
                for (const names of [["e_0", "e_1", "e_3"], ["t_0", "t_1"]]) {
                    if (!names.every((name) => shards.has(name)))
                        continue;
                    try {
                        const decoded = (0, codec_1.decodeContentShards)(...names.map((name) => shards.get(name)));
                        const images = [];
                        const text = (0, codec_1.normalizeText)(names[0] === "e_0" ? (0, codec_1.htmlToText)(decoded, images) : decoded);
                        if (text.length > best.length) {
                            best = text;
                            bestImages = images;
                        }
                        if (text.replace(/\s/g, "").length >= minimumLength && !text.includes("\uFFFD")) {
                            emitImages(images);
                            return text;
                        }
                    }
                    catch { /* 等待后续完整响应，不返回校验失败的正文。 */ }
                }
                await page.waitForTimeout(200);
            }
            checkActive();
            const rendered = await page.evaluate(() => {
                const state = window.__INITIAL_STATE__?.reader;
                const candidates = document.querySelectorAll(".readerChapterContent, [class*='readerChapterContent'], article");
                let text = "";
                for (const element of candidates) {
                    const value = element.innerText?.trim() || "";
                    if (value.length > text.length)
                        text = value;
                }
                return { text, bookId: state?.bookId, chapterUid: state?.currentChapter?.chapterUid };
            });
            // 页面跳转到其他章节时，不能把其正文作为目标章节返回。
            if (rendered.bookId && rendered.chapterUid !== undefined
                && (0, codec_1.encodeWeReadValue)(rendered.bookId) === target[0]
                && (0, codec_1.encodeWeReadValue)(rendered.chapterUid) === target[1] && rendered.text.length > best.length) {
                emitImages([]);
                return rendered.text;
            }
            emitImages(bestImages);
            return best;
        })();
        const timeout = new Promise((_, reject) => {
            cancel = () => {
                expired = true;
                reject(new Error("操作已取消"));
            };
            options.signal?.addEventListener("abort", cancel, { once: true });
            timer = setTimeout(() => {
                expired = true;
                reject(new Error("微信读书渲染正文读取超时"));
            }, RENDERED_CHAPTER_TIMEOUT_MS);
            if (options.signal?.aborted)
                cancel();
        });
        return await Promise.race([operation, timeout]);
    }
    finally {
        expired = true;
        if (timer)
            clearTimeout(timer);
        if (cancel)
            options.signal?.removeEventListener("abort", cancel);
        await close();
    }
}
async function launchChrome() {
    // Windows/Mac 上 Edge 与 Chrome 同为 Chromium，可平替网页渲染。
    for (const channel of ["chrome", "msedge"]) {
        try {
            return await playwright_core_1.chromium.launch({ channel, headless: true });
        }
        catch {
            // 试下一个 channel
        }
    }
    return playwright_core_1.chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
}
function parseCookies(cookieHeader) {
    return cookieHeader.split(";").map((part) => part.trim()).filter(Boolean).flatMap((part) => {
        const separator = part.indexOf("=");
        if (separator <= 0)
            return [];
        return [{ name: part.slice(0, separator), value: part.slice(separator + 1), domain: ".weread.qq.com", path: "/" }];
    });
}
function withTimeout(task, timeoutMs, label) {
    let timer;
    return Promise.race([
        task,
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`${label}超时`)), timeoutMs);
        })
    ]).finally(() => { if (timer)
        clearTimeout(timer); });
}
//# sourceMappingURL=renderedChapter.js.map