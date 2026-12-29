"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.splitForStatusBar = splitForStatusBar;
const OPENING_AT_END = /(?:[【「『（(\[{《〈〔〖“‘] *)+$/;
const CLOSING_AT_START = /^(?: *[】」』）)\]}》〉〕〗”’。！？!?；;…])+/;
function splitForStatusBar(text, maxLength) {
    const normalized = text.replace(/\s+/g, " ").trim();
    if (!normalized)
        return [];
    const sentences = normalized.match(/[^。！？!?；;…]*[。！？!?；;…]+(?: *[】」』）)\]}》〉〕〗”’]+)*|[^。！？!?；;…]+/g) || [normalized];
    const result = [];
    for (const sentence of sentences) {
        let remaining = sentence.trim();
        while (remaining.length > maxLength) {
            const search = remaining.slice(0, maxLength + 1);
            const positions = [search.lastIndexOf("，"), search.lastIndexOf(","), search.lastIndexOf("、"), search.lastIndexOf("："), search.lastIndexOf(":"), search.lastIndexOf(" ")];
            let boundary = Math.max(...positions, Math.floor(maxLength * 0.6)) + 1;
            // 切点落在括号边缘时，左括号跟后文走，右括号和句末标点跟前文走。
            const opening = remaining.slice(0, boundary).match(OPENING_AT_END);
            if (opening?.index)
                boundary = opening.index;
            else
                boundary += remaining.slice(boundary).match(CLOSING_AT_START)?.[0].length ?? 0;
            result.push(remaining.slice(0, boundary).trim());
            remaining = remaining.slice(boundary).trim();
        }
        if (remaining)
            result.push(remaining);
    }
    return result;
}
//# sourceMappingURL=statusText.js.map