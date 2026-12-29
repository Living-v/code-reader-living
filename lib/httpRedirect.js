"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveSafeRedirect = resolveSafeRedirect;
function resolveSafeRedirect(requestUrl, location) {
    const current = new URL(requestUrl);
    const redirected = new URL(location, current);
    if (redirected.origin !== current.origin) {
        throw new Error(`拒绝跨站重定向：${current.hostname} → ${redirected.hostname}`);
    }
    return redirected.toString();
}
//# sourceMappingURL=httpRedirect.js.map