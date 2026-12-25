export function paginate(items, query, size = 20) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const page = Math.min(pages, Math.max(1, Number.parseInt(query.page, 10) || 1));
  const link = (n) => `?${new URLSearchParams({ ...query, page: String(n) })}`;
  return {
    items: items.slice((page - 1) * size, page * size),
    pager: { page, pages, total: items.length, prev: page > 1 ? link(page - 1) : "", next: page < pages ? link(page + 1) : "" },
  };
}
