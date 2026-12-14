// enable's plugin check parses the Vite config: only a real octaneEnable() call inside the plugins array
// of the default export counts. Comments and strings do not.
import { describe, expect, it } from 'vitest';
import { configInstallsEnable } from '../../src/enable/checks.js';

const IMP = `import { octaneEnable } from 'octane-anything/vite';\n`;
describe('configInstallsEnable', () => {
  it('accepts the documented forms', () => {
    expect(configInstallsEnable(`${IMP}export default { plugins: [octaneEnable(), react()] };`)).toBe(true);
    expect(configInstallsEnable(`${IMP}import { defineConfig } from 'vite';\nexport default defineConfig({ plugins: [octaneEnable({}), octane()] });`)).toBe(true);
    expect(configInstallsEnable(`${IMP}export default defineConfig(() => ({ plugins: [octaneEnable()] }));`)).toBe(true);
    expect(configInstallsEnable(`${IMP}export default defineConfig(({ mode }) => { return { plugins: [mode && octaneEnable()] }; });`)).toBe(false);
    expect(configInstallsEnable(`${IMP}const plugins = [octaneEnable()];\nconst config = { plugins };\nexport default config;`)).toBe(true);
    expect(configInstallsEnable(`import { octaneEnable as oe } from 'octane-anything/vite';\nexport default { plugins: [oe()] };`)).toBe(true);
    expect(configInstallsEnable(`import * as oa from 'octane-anything/vite';\nexport default { plugins: [oa.octaneEnable()] };`)).toBe(true);
    expect(configInstallsEnable(`const { octaneEnable } = require('octane-anything/vite');\nmodule.exports = { plugins: [octaneEnable()] };`, 'vite.config.cjs')).toBe(true);
  });
  it('refuses a mention in a comment or a string', () => {
    expect(configInstallsEnable(`// ${IMP}// plugins: [octaneEnable()]\nexport default { plugins: [react()] };`)).toBe(false);
    expect(configInstallsEnable(`${IMP}/* octaneEnable() */\nexport default { plugins: [react()] /* octaneEnable() */ };`)).toBe(false);
    expect(configInstallsEnable(`${IMP}export default { plugins: [react()], note: "octaneEnable()" };`)).toBe(false);
    expect(configInstallsEnable(`${IMP}export default { plugins: [react(), 'octaneEnable()'] };`)).toBe(false);
  });
  it('refuses an import that is never called, a call outside plugins, and a call from another module', () => {
    expect(configInstallsEnable(`${IMP}export default { plugins: [react()] };`)).toBe(false);
    expect(configInstallsEnable(`${IMP}octaneEnable();\nexport default { plugins: [react()] };`)).toBe(false);
    expect(configInstallsEnable(`${IMP}export default { define: { x: octaneEnable() }, plugins: [react()] };`)).toBe(false);
    expect(configInstallsEnable(`import { octaneEnable } from 'somewhere-else';\nexport default { plugins: [octaneEnable()] };`)).toBe(false);
    expect(configInstallsEnable(`${IMP}export const named = { plugins: [octaneEnable()] };\nexport default { plugins: [] };`)).toBe(false);
    expect(configInstallsEnable(`${IMP}function f() { return octaneEnable(); }\nexport default { plugins: [react()] };`)).toBe(false);
  });
});
