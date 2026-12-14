const name = ['re', 'act'].join('');
const reactP = import(/* @vite-ignore */ name);
export function X() @{ <button onClick={() => reactP.then((r) => console.log(typeof r.createElement))}>{'Hi'}</button> }
