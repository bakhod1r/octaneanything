import { version } from './shim';
export function X() @{ <button data-v={version ? undefined : 'x'}>{'Hi'}</button> }
