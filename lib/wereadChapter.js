"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildWeReadSkillRequest = buildWeReadSkillRequest;
exports.fetchWeReadChapterShards = fetchWeReadChapterShards;
const WEREAD_SKILL_VERSION = "1.0.6";
function buildWeReadSkillRequest(apiName, params) {
    return { api_name: apiName, skill_version: WEREAD_SKILL_VERSION, ...params };
}
async function fetchWeReadChapterShards(fetchShard, preferHtml = false) {
    if (!preferHtml) {
        try {
            const [t0, t1] = await Promise.all([
                fetchShard("/web/book/chapter/t_0"),
                fetchShard("/web/book/chapter/t_1")
            ]);
            return { mode: "text", shards: [t0, t1] };
        }
        catch {
            // 任一文本分片失败时改用完整 HTML，不能将残缺正文当成成功。
        }
    }
    const e0 = await fetchShard("/web/book/chapter/e_0");
    const [e1, e3] = await Promise.all([
        fetchShard("/web/book/chapter/e_1"),
        fetchShard("/web/book/chapter/e_3")
    ]);
    return { mode: "html", shards: [e0, e1, e3] };
}
//# sourceMappingURL=wereadChapter.js.map