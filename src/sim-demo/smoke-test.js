// Headless smoke test for the simulation demo.
// Runs the page's script under a minimal DOM stub and checks the core behaviour.
// Usage: node src/sim-demo/smoke-test.js [index.html|madrid.html]
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const page = process.argv[2] || 'index.html';
const html = fs.readFileSync(path.join(__dirname, page), 'utf8');
let js = html.split('<script>').pop().split('</script>')[0];
js = js.replace(/\}\s*$/, ';globalThis.SIM={get live(){return live},get risk(){return risk},get sp(){return sp},ui,B,SH,SV,RES,newSim,ignite,step,GW};}');

const el = () => ({
  style: {}, textContent: '', innerHTML: '', disabled: false,
  setAttribute(a, b) { this[a] = b }, addEventListener(t, f) { this._click = f },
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

check('wind pushes the fire downwind (wind direction is where it comes from)', () => {
  const { newSim, ignite, step, GW } = SIM;
  for (const [from, ax, sign] of [[270, 'x', 1], [90, 'x', -1], [180, 'y', -1], [0, 'y', 1]]) {
    let sum = 0, n = 0;
    for (let r = 0; r < 5; r++) {
      const s = newSim(false); ignite(s, 55 * GW + 40);
      while (s.act.length && s.t < 45) step(s, from, 10, 1, Math.random);
      for (let i = 0; i < s.st.length; i++) if (s.st[i]) { sum += ax === 'x' ? i % GW - 40 : Math.floor(i / GW) - 55; n++ }
    }
    assert(sign * sum / n > 5, `wind from ${from}: centroid shift ${sum / n} cells on ${ax}`);
  }
});
check('the head fire runs faster in stronger wind', () => {
  const { newSim, ignite, step, GW } = SIM;
  const head = u => { let d = 0; for (let r = 0; r < 5; r++) { const s = newSim(false); for (let y = 50; y < 61; y++) ignite(s, y * GW + 3);
    while (s.act.length && s.t < 30) step(s, 270, u, 1, Math.random); let mx = 3; for (let i = 0; i < s.st.length; i++) { const x = i % GW; if (s.st[i] && x < 75 && x > mx) mx = x } d += mx - 3 } return d / 5 };
  const calm = head(0), windy = head(10);
  assert(windy > calm * 1.5, `head fire moved ${calm} cells at 0 m/s, ${windy} at 10 m/s`);
});
check('wind arrow points downwind', () => {
  els.wdir.oninput({ target: { value: '225' } });
  assert.strictEqual(els.arrow.transform, 'rotate(225)'); // the arrow is drawn pointing south, so 225 deg clockwise points north-east
  els.wdir.oninput({ target: { value: '240' } });
});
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
check('a click on the wildland starts the fire', () => {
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
