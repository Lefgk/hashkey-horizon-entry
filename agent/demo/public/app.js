const $ = (id) => document.getElementById(id);
const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);
const LABEL = { ok: 'OK', blocked: 'BLOCKED', fail: 'FAILED', info: 'INFO' };
let state;

function paint(s) {
  $('vaultBal').textContent = Number(s.vaultBalance).toFixed(2);
  $('sellerBal').textContent = Number(s.sellerBalance).toFixed(2);
  $('spent').textContent = Number(s.spentInWindow).toFixed(2);
  $('periodCap').textContent = Number(s.periodCap).toFixed(0);
  $('perTx').textContent = Number(s.perTxCap).toFixed(0);
  $('gaugeFill').style.width = Math.min(100, (Number(s.spentInWindow) / Number(s.periodCap)) * 100) + '%';
}

async function load() {
  state = await (await fetch('/api/state')).json();
  paint(state.snapshot);
  $('vaultAddr').textContent = short(state.addresses.vault);
  $('addrs').innerHTML = Object.entries(state.addresses).map(([k, v]) => `${k}: ${v}`).join('<br>');
  $('buttons').innerHTML = '';
  for (const s of state.scenarios) {
    const b = document.createElement('button');
    b.textContent = s.title;
    b.onclick = () => run(s.name);
    $('buttons').appendChild(b);
  }
}

async function run(name) {
  const all = document.querySelectorAll('button');
  all.forEach((b) => (b.disabled = true));
  $('timeline').innerHTML = '';
  $('headline').className = 'headline';
  $('headline').textContent = 'Running on the local chain…';
  try {
    const r = await (await fetch('/api/run/' + name, { method: 'POST' })).json();
    if (r.error) throw new Error(r.error);
    $('headline').className = 'headline ' + r.outcome;
    $('headline').textContent = r.headline;
    r.steps.forEach((s, i) => {
      const li = document.createElement('li');
      li.style.animationDelay = i * 0.12 + 's';
      li.innerHTML = `<span class="chip ${s.status}">${LABEL[s.status]}</span><div><b></b><span></span>${s.tx ? `<br><small>tx ${s.tx}</small>` : ''}</div>`;
      li.querySelector('b').textContent = s.step;
      li.querySelector('span:not(.chip)').textContent = s.detail;
      $('timeline').appendChild(li);
    });
    paint(r.after);
  } catch (e) {
    $('headline').textContent = 'Error: ' + e.message;
  } finally {
    all.forEach((b) => (b.disabled = false));
  }
}

$('resetBtn').onclick = async () => paint((await (await fetch('/api/reset', { method: 'POST' })).json()).snapshot);
load();
