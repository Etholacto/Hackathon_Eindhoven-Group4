// Headless smoke test for the simulation demo.
// Runs the page's script under a minimal DOM stub and checks the core behaviour.
// Usage: node src/sim-demo/smoke-test.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
let js = html.split('<script>').pop().split('</script>')[0];
js = js.replace(/\}\s*$/, ';globalThis.SIM={get live(){return live},get risk(){return risk},get sp(){return sp},ui,B,SH,SV,RES};}');

const el = () => ({
  style: {}, textContent: '', innerHTML: '', disabled: false,
  setAttribute() {}, addEventListener(t, f) { this._click = f },
  getContext: () => new Proxy({}, { get: (t, k) => k === 'createImageData' ? (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) : () => {} }),
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 550 }),
  clientWidth: 900, clientHeight: 260, tBodies: [{ innerHTML: '' }],
});
const els = {};
global.document = { getElementById: id => els[id] || (els[id] = el()), createElement: el };
global.ResizeObserver = class { observe() {} };
global.devicePixelRatio = 1;
let queue = [];
global.requestAnimationFrame = f => queue.push(f);
global.setTimeout = () => 0;
global.clearTimeout = () => 0;

eval(js);
let ts = 0;
const frames = n => { for (let i = 0; i < n; i++) { const q = queue; queue = []; ts += 100; for (const f of q) f(ts) } };
const check = (name, fn) => { fn(); console.log('ok  ' + name) };

frames(3000); // let the risk assessment finish

check('risk assessment finishes and rates every building', () => {
  assert(SIM.risk, 'risk is null');
  assert.strictEqual(SIM.risk.p.length, SIM.B.length);
});
check('firebreak lowers the number of high-risk buildings', () => {
  const hi = SIM.risk.cls0.filter(c => c === 2).length, hib = SIM.risk.cls1.filter(c => c === 2).length;
  assert(hib < hi, `with firebreak ${hib}, without ${hi}`);
});
check('averaged people outcome: firebreak and an earlier alert both lower it', () => {
  const [off, on] = SIM.risk.ppl;
  assert(on < off, `with firebreak ${on}, without ${off}`);
  els.alert.onchange({ target: { value: '5' } });
  const early = SIM.risk.ppl[0];
  els.alert.onchange({ target: { value: '15' } });
  assert(early < off, `alert 5 min ${early}, 15 min ${off}`);
  console.log(`    still home when fire arrives, per fire: ${off.toFixed(0)} -> ${on.toFixed(0)} with firebreak; ${early.toFixed(0)} with a 5-min alert`);
});
check('shelter suggestion picks safe sites only', () => {
  assert(SIM.sp && SIM.sp.sug.length > 0, 'no suggestion');
  assert(SIM.sp.sug.every(s => s.safe));
});
check('no fire burns before the user clicks', () => {
  assert.strictEqual(SIM.live.act.length, 0);
  assert.strictEqual(SIM.live.burnt, 0);
  assert.strictEqual(els.play.disabled, true);
});
check('a click on the heath starts the fire', () => {
  els.fig._click({ clientX: 90, clientY: 250 });
  assert(SIM.live.act.length > 0);
  assert.strictEqual(els.play.disabled, false);
});
check('people are conserved: evacuated + exposed + at home = residents', () => {
  frames(1500);
  const L = SIM.live, home = L.home.reduce((a, b) => a + b, 0);
  assert(L.ts.length > 0, 'no time series');
  assert(Math.abs(L.evac + L.exp + home - SIM.RES) < 1, `${L.evac}+${L.exp}+${home} != ${SIM.RES}`);
});
check('clear fire resets the map', () => {
  els.reset.onclick();
  assert.strictEqual(SIM.live.burnt, 0);
  assert.strictEqual(SIM.live.ts.length, 0);
});
console.log('all checks passed');
