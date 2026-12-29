// 部屋の共有。状態は招待リンク内の鍵で暗号化し、公開MQTTブローカー経由で中継する。
// 競合時は rev が大きい方、同じなら k が大きい方を全端末が採用する。
window.POKER_NET = async ({ adopt, stat, setStore }) => {
  const BROKERS = window.POKER_BROKERS || ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
  const main = document.querySelector('main'), el = (t, p) => Object.assign(document.createElement(t), p);
  let room = (location.hash.match(/^#r-([0-9a-f]{32})$/) || [])[1];
  if (!room) {
    const box = el('section', { id: 'gate' });
    box.style.cssText = 'background:var(--rail);border-radius:16px;padding:20px;margin-top:16px';
    box.append(el('h2', { textContent: '部屋を作って、みんなを招待' }), el('p', { textContent: '1人が部屋を作り、ほかの人は招待リンクかQRコードから入ってください。' }));
    const b = el('button', { id: 'create', className: 'main', textContent: '新しい部屋を作る' });
    b.style.cssText = 'width:100%;min-height:58px;font-size:18px';
    box.append(b);
    let last = ''; try { last = localStorage.getItem('holdem-room') || ''; } catch {}
    if (/^[0-9a-f]{32}$/.test(last)) {
      const c = el('button', { textContent: '前回の部屋に戻る' }); c.style.cssText = 'width:100%;margin-top:10px';
      c.onclick = () => { location.hash = 'r-' + last; location.reload(); }; box.append(c);
    }
    document.querySelectorAll('main > :not(header):not(dialog)').forEach(x => { x.style.display = 'none'; });
    main.append(box); stat('');
    b.onclick = () => {
      location.hash = 'r-' + [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');
      location.reload();
    };
    return;
  }
  addEventListener('hashchange', () => location.reload());
  try { localStorage.setItem('holdem-room', room); } catch {}

  const link = location.href, inv = el('button', { id: 'invite', textContent: '招待' });
  document.querySelector('header').append(inv);
  const dlg = el('dialog', { id: 'inv' }); main.append(dlg);
  inv.onclick = () => {
    const q = qrcode(0, 'M'); q.addData(link); q.make();
    const img = el('img', { src: q.createDataURL(6, 16), alt: '招待リンクのQRコード' });
    img.style.cssText = 'display:block;width:min(280px,100%);margin:0 auto 12px;border-radius:8px;image-rendering:pixelated';
    const share = el('button', { className: 'main', textContent: navigator.share ? 'LINEなどで送る' : 'リンクをコピー' });
    share.onclick = async () => {
      try { if (navigator.share) await navigator.share({ title: 'ホールデム卓', url: link }); else { await navigator.clipboard.writeText(link); share.textContent = 'コピーしました'; } } catch {}
    };
    const close = el('button', { textContent: '閉じる' }); close.onclick = () => dlg.close();
    const row = el('div', { className: 'row' }); row.append(share, close);
    dlg.replaceChildren(el('h2', { textContent: 'カメラで読み取って入室' }), img, row); dlg.showModal();
  };

  const enc = new TextEncoder(), sha = s => crypto.subtle.digest('SHA-256', enc.encode(s));
  const topic = 'holdem-table/' + [...new Uint8Array(await sha('topic:' + room))].slice(0, 16).map(x => x.toString(16).padStart(2, '0')).join('');
  const key = await crypto.subtle.importKey('raw', await sha('key:' + room), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const seal = async o => { const iv = crypto.getRandomValues(new Uint8Array(12)), c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(o)))), r = new Uint8Array(12 + c.length); r.set(iv); r.set(c, 12); return r; };
  const open = async u => JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, key, u.slice(12))));

  const newer = (a, b) => !b || a.rev > b.rev || (a.rev === b.rev && a.k > b.k);
  const save = 'holdem-s-' + topic.slice(-8);
  let best = null, ready = false, waiter = null, heal = 0;
  try { best = JSON.parse(localStorage.getItem(save)); } catch {}
  const keep = s => { best = s; try { localStorage.setItem(save, JSON.stringify(s)); } catch {} };
  const up = () => clients.filter(c => c.connected);
  const send = async s => { const m = await seal(s); for (const c of up()) c.publish(topic, m, { qos: 1, retain: true }); };
  const show = () => { ready = true; adopt(best && JSON.parse(JSON.stringify(best))); };
  const status = () => { const n = up().length; stat(!n ? '再接続中…' : ready ? '共有中' : '接続中…'); };
  const got = async u => {
    let s; try { s = await open(new Uint8Array(u)); } catch { return; }
    if (!Number.isInteger(s?.rev) || !Array.isArray(s.players)) return;
    if (waiter && s.k === waiter.k && s.rev === waiter.rev) waiter.done();
    if (newer(s, best)) { keep(s); show(); status(); }
    else if (s.rev !== best.rev || s.k !== best.k) { clearTimeout(heal); heal = setTimeout(() => send(best), 200 + Math.random() * 1000); }
    else if (!ready) { show(); status(); }
  };
  setStore({
    save: async (n, base) => {
      if (!up().length) throw Error('offline');
      if (best && best.rev !== base) return JSON.parse(JSON.stringify(best));
      const prev = best;
      await new Promise((ok, ng) => {
        const t = setTimeout(() => { waiter = null; ng(Error('timeout')); }, 6000);
        waiter = { k: n.k, rev: n.rev, done: () => { clearTimeout(t); waiter = null; ok(); } };
        send(n).catch(ng);
      }).catch(e => { if (best === prev) throw e; });
      if (best && best.k !== n.k && newer(best, n)) return JSON.parse(JSON.stringify(best));
    }
  });
  const clients = BROKERS.map(u => mqtt.connect(u, { keepalive: 20, reconnectPeriod: 1500, connectTimeout: 8000, clean: true, clientId: 'hd' + Math.random().toString(36).slice(2, 14) }));
  for (const c of clients) {
    c.on('message', (t, m) => got(m)); c.on('close', status); c.on('error', () => {});
    c.on('connect', () => {
      c.subscribe(topic, { qos: 1 }, () => {
        status();
        // 保存済みの状態が届く時間を待ってから、手元の最新を配り直す
        setTimeout(() => { if (!c.connected) return; if (best) send(best); if (!ready) show(); status(); }, 2500);
      });
    });
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) for (const c of clients) if (!c.connected) c.reconnect(); });
  setTimeout(() => { if (!up().length) stat('接続できません。通信環境を確認してください'); }, 12000);
};
