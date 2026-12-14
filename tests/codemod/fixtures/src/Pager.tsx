import { useState } from 'react';
import ReactPaginate from 'react-paginate';
export function Pager() {
  const [page, setPage] = useState(0);
  return <div><p>page {page + 1}</p><ReactPaginate pageCount={5} onPageChange={(s) => setPage(s.selected)} /></div>;
}
