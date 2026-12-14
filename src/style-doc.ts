// Node-only helper: one detached jsdom document the normalizer parses inline styles with.
import { JSDOM } from 'jsdom';
import { useStyleDocument } from './normalize.js';

let dom: JSDOM | undefined;
export function useSharedStyleDocument(): void {
  dom ??= new JSDOM('<!doctype html><html><body></body></html>');
  useStyleDocument(dom.window.document as unknown as Parameters<typeof useStyleDocument>[0]);
}
