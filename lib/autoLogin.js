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
exports.captureWeReadSession = captureWeReadSession;
exports.captureFanqieSession = captureFanqieSession;
const vscode = __importStar(require("vscode"));
const playwright_core_1 = require("playwright-core");
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
async function captureWeReadSession(signal) {
    let browser;
    let context;
    try {
        throwIfCancelled(signal);
        browser = await launchSystemChrome();
        signal?.addEventListener("abort", () => { void browser?.close().catch(() => undefined); }, { once: true });
        context = await browser.newContext();
        const page = await context.newPage();
        await page.goto("https://weread.qq.com/", { waitUntil: "domcontentloaded" });
        vscode.window.showInformationMessage("请在新打开的 Chrome 中扫码登录微信读书，然后打开一本书并翻一页。插件检测到阅读请求后会自动完成配置。");
        const request = await waitForReadRequest(page, signal);
        const cookies = await context.cookies("https://weread.qq.com");
        const cookie = cookies.map((item) => `${item.name}=${item.value}`).join("; ");
        const headers = await request.allHeaders();
        const protectedHeaders = {};
        for (const [name, value] of Object.entries(headers)) {
            if (/^x-wrpa-\d+$/i.test(name))
                protectedHeaders[name.toLowerCase()] = value;
        }
        if (!cookie.includes("wr_vid=") || !cookie.includes("wr_skey=")) {
            throw new Error("已捕获阅读请求，但没有获取到完整微信读书 Cookie，请重新扫码登录");
        }
        if (!Object.keys(protectedHeaders).length) {
            throw new Error("阅读请求中没有 x-wrpa 授权头，请确认已打开正文并实际翻了一页");
        }
        return {
            cookie,
            userAgent: headers["user-agent"] || await page.evaluate(() => navigator.userAgent),
            referer: headers.referer || page.url(),
            origin: headers.origin || "https://weread.qq.com",
            protectedHeaders
        };
    }
    finally {
        await context?.close().catch(() => undefined);
        await browser?.close().catch(() => undefined);
    }
}
async function captureFanqieSession(signal) {
    let browser;
    let context;
    try {
        throwIfCancelled(signal);
        browser = await launchSystemChrome();
        signal?.addEventListener("abort", () => { void browser?.close().catch(() => undefined); }, { once: true });
        context = await browser.newContext();
        const page = await context.newPage();
        await gotoFanqiePage(page, "https://fanqienovel.com/bookshelf");
        vscode.window.showInformationMessage("请在新打开的 Chrome 中登录番茄小说。登录成功后必须随意打开一本小说的正文页面；插件检测到已登录的章节正文后才会完成配置。");
        const account = await waitForFanqieReader(page, context, signal);
        const cookies = await context.cookies("https://fanqienovel.com");
        const storageState = await context.storageState({ indexedDB: true });
        const sessionStorage = await page.evaluate(() => Object.keys(window.sessionStorage).map((name) => ({ name, value: window.sessionStorage.getItem(name) || "" })));
        if (!cookies.length)
            throw new Error("登录成功后没有获取到番茄网页登录 Cookie");
        return {
            cookies: cookies.map(({ name, value, domain, path, expires, httpOnly, secure, sameSite }) => ({ name, value, domain, path, expires, httpOnly, secure, sameSite })),
            userAgent: await page.evaluate(() => navigator.userAgent),
            isVip: account.isVip,
            readerUrl: account.readerUrl,
            readerAccessVerified: true,
            storageState: {
                cookies: storageState.cookies,
                origins: storageState.origins
            },
            sessionStorage
        };
    }
    finally {
        await context?.close().catch(() => undefined);
        await browser?.close().catch(() => undefined);
    }
}
async function launchSystemChrome() {
    let lastError;
    // Windows/Mac 上 Edge 与 Chrome 同为 Chromium，可平替扫码登录。
    for (const channel of ["chrome", "msedge"]) {
        try {
            return await playwright_core_1.chromium.launch({ channel, headless: false });
        }
        catch (error) {
            lastError = error;
        }
    }
    if (process.platform === "darwin") {
        try {
            return await playwright_core_1.chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: false });
        }
        catch (error) {
            lastError = error;
        }
    }
    throw new Error(`没有找到可用的 Chrome 或 Edge：${lastError instanceof Error ? lastError.message : String(lastError)}`);
}
function waitForReadRequest(page, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new Error("登录已取消"));
            return;
        }
        const timeout = setTimeout(() => {
            signal?.removeEventListener("abort", cancel);
            page.off("request", listener);
            reject(new Error("等待登录超时。请重新执行自动登录，并在 5 分钟内扫码、打开书籍和翻页"));
        }, LOGIN_TIMEOUT_MS);
        const cancel = () => {
            clearTimeout(timeout);
            page.off("request", listener);
            reject(new Error("登录已取消"));
        };
        const listener = (request) => {
            if (!request.url().includes("/web/book/read") || request.method() !== "POST")
                return;
            clearTimeout(timeout);
            signal?.removeEventListener("abort", cancel);
            page.off("request", listener);
            resolve(request);
        };
        page.on("request", listener);
        signal?.addEventListener("abort", cancel, { once: true });
    });
}
async function waitForFanqieReader(page, context, signal) {
    const started = Date.now();
    while (Date.now() - started < LOGIN_TIMEOUT_MS) {
        throwIfCancelled(signal);
        const account = await page.evaluate(() => {
            const state = window.__INITIAL_STATE__;
            const common = state?.common;
            const body = document.body?.innerText || "";
            const chapterData = state?.reader?.chapterData || {};
            const expected = Number(chapterData.chapterWordNumber || 0);
            const contentText = document.querySelector(".muye-reader-content")?.innerText?.trim() || "";
            const hasVipElement = Array.from(document.querySelectorAll('[class*="vip"], [title*="VIP"], [alt*="VIP"]'))
                .some((element) => element.offsetParent !== null);
            const hasPaywall = Boolean(document.querySelector(".muye-to-vip, .toutiao-to-vip"));
            const lockedChapterIsComplete = Boolean(chapterData.isChapterLock)
                && expected > 0
                && contentText.length >= expected * 0.45
                && !hasPaywall;
            const loginButtonVisible = Array.from(document.querySelectorAll("button, div, span"))
                .some((element) => element.offsetParent !== null && /^(登录|注册|会员登录后，可在网页畅读全文)$/.test(element.innerText.trim()));
            const accountVisible = Array.from(document.querySelectorAll('[class*="user" i], [class*="avatar" i], [class*="account" i]'))
                .some((element) => element.offsetParent !== null && element.getBoundingClientRect().width > 0);
            const paragraphCount = document.querySelectorAll(".muye-reader-content p").length;
            return {
                identity: String(common?.id || common?.name || common?.avatar || ""),
                isVip: Boolean(common?.isVip) || hasVipElement || /VIP|SVIP|正在使用会员特权/.test(body) || lockedChapterIsComplete,
                accountVisible,
                loginButtonVisible,
                readerReady: /^\/reader\/\d+/.test(location.pathname)
                    && paragraphCount >= 2
            };
        }).catch(() => ({ identity: "", isVip: false, accountVisible: false, loginButtonVisible: true, readerReady: false }));
        const cookies = await context.cookies("https://fanqienovel.com");
        const hasAccountCookie = cookies.some((cookie) => /^(sessionid|sessionid_ss|sid_tt|sid_guard|uid_tt|uid_tt_ss)$/i.test(cookie.name) && cookie.value);
        const loggedIn = Boolean(account.identity) || account.accountVisible || (hasAccountCookie && !account.loginButtonVisible);
        if (loggedIn && account.readerReady)
            return { isVip: account.isVip, readerUrl: page.url() };
        await page.waitForTimeout(1000);
    }
    throw new Error("等待番茄正文请求超时。请在 5 分钟内完成登录，并打开任意一本小说的正文页面");
}
function throwIfCancelled(signal) {
    if (signal?.aborted)
        throw new Error("登录已取消");
}
async function gotoFanqiePage(page, url) {
    try {
        await page.goto(url, { waitUntil: "commit", timeout: 20_000 });
    }
    catch (error) {
        if (!page.url().startsWith("https://fanqienovel.com/"))
            throw error;
    }
    await page.waitForTimeout(800);
}
//# sourceMappingURL=autoLogin.js.map