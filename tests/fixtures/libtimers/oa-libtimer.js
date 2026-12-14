export function deferMark(el) {
  setTimeout(() => el.setAttribute('data-t', '1'), 0);
  requestAnimationFrame(() => el.setAttribute('data-r', '1'));
  setTimeout(() => el.setAttribute('data-slow', '1'), 50);
}
