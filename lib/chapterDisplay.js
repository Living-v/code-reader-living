"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.formatChapterTitle = formatChapterTitle;
exports.buildChapterFragments = buildChapterFragments;
const statusText_1 = require("./statusText");
function hasChapterNumber(title) {
    return /^第\s*[0-9０-９一二三四五六七八九十百千万零〇两]+\s*[章节回卷]/.test(title.trim());
}
function formatChapterTitle(providerId, title, chapterIndex) {
    const normalized = title.trim();
    if (providerId !== "weread" || hasChapterNumber(normalized))
        return normalized;
    return `第${chapterIndex + 1}章 ${normalized}`;
}
function buildChapterFragments(title, text, maxLength) {
    const body = (0, statusText_1.splitForStatusBar)(text, maxLength);
    return title.trim() ? [title.trim(), ...body] : body;
}
//# sourceMappingURL=chapterDisplay.js.map