"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildBookshelfPickItems = buildBookshelfPickItems;
exports.bookshelfRefreshMessage = bookshelfRefreshMessage;
function buildBookshelfPickItems(books, currentBookId, hasMore, backgroundSyncing, loadLabel) {
    const items = [
        { label: "$(refresh) 刷新书架", description: "从阅读服务重新获取书架", alwaysShow: true, refresh: true }
    ];
    items.push(...books.map((book) => ({
        label: book.title,
        description: book.bookId === currentBookId ? `当前书籍 · ${book.author}` : book.author,
        book
    })));
    items.push(hasMore
        ? { label: loadLabel || "$(add) 加载更多", description: backgroundSyncing ? "后台正在同步完整书架，也可以立即加载下一批" : "继续读取下一批书籍", alwaysShow: true, loadMore: true }
        : { label: "$(check) 没有更多了", description: `共加载 ${books.length} 本`, alwaysShow: true });
    if (backgroundSyncing) {
        items.push({ label: "$(sync~spin) 正在后台同步完整书架…", description: "正文和目录请求会优先处理", alwaysShow: true });
    }
    return items;
}
function bookshelfRefreshMessage(previous, refreshed) {
    const previousIds = new Set(previous.map((book) => book.bookId));
    const refreshedIds = new Set(refreshed.map((book) => book.bookId));
    const added = [...refreshedIds].filter((bookId) => !previousIds.has(bookId)).length;
    const removed = [...previousIds].filter((bookId) => !refreshedIds.has(bookId)).length;
    return `书架已刷新：新增 ${added} 本，移除 ${removed} 本，共 ${refreshed.length} 本。`;
}
//# sourceMappingURL=bookshelfItems.js.map