"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseWeReadVid = parseWeReadVid;
exports.extractWeReadShelfBooks = extractWeReadShelfBooks;
function parseWeReadVid(cookie) {
    const match = cookie.match(/(?:^|;\s*)wr_vid=([^;]+)/);
    return match?.[1]?.trim() || undefined;
}
function extractWeReadShelfBooks(payload) {
    const root = payload && typeof payload === "object" ? payload : {};
    const shelf = root.shelf && typeof root.shelf === "object" ? root.shelf : root;
    const books = [shelf.books, shelf.rawBooks, shelf.booksAndArchives].find(Array.isArray) || [];
    const result = books.flatMap((value) => {
        if (!value || typeof value !== "object")
            return [];
        const item = value;
        const book = item.bookInfo && typeof item.bookInfo === "object"
            ? item.bookInfo
            : item;
        const bookId = String(book.bookId || "");
        const title = String(book.title || "");
        if (!bookId || !title)
            return [];
        return [{
                bookId,
                title,
                author: String(book.author || ""),
                cover: book.cover ? String(book.cover) : undefined
            }];
    });
    const unique = result.filter((book, index) => result.findIndex((item) => item.bookId === book.bookId) === index);
    if (!Array.isArray(shelf.bookIds))
        return unique;
    // 详情数组的顺序不代表书架顺序，按服务端书架索引重排。
    const positions = new Map();
    for (const value of shelf.bookIds) {
        const id = typeof value === "object" && value ? String(value.bookId || "") : String(value);
        if (id && !positions.has(id))
            positions.set(id, positions.size);
    }
    return unique.sort((a, b) => (positions.get(a.bookId) ?? Infinity) - (positions.get(b.bookId) ?? Infinity));
}
//# sourceMappingURL=wereadShelf.js.map