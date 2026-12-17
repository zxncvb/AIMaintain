'use strict';
/* MES 演示系统前端逻辑（无框架） */
const S = { token: localStorage.getItem('mes_token') || '', user: null, view: 'dashboard', woFilter: { q: '', status: '' }, woFirst: true, matFirst: true };
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS_CLASS = { '待生产': 's0', '生产中': 's1', '待检': 's2', '已完工': 's3', '返工中': 's4', '已关闭': 's5' };
const ROLE_NAME = { admin: '管理员', leader: '班组长', operator: '操作工', quality: '质量员' };
const ROLE_INITIAL = { admin: '管', leader: '班', operator: '工', quality: '质' };
const VIEW_SUB = {
  dashboard: '计划、进度与异常的当日汇总',
  workorders: '建单、开工、报工、质检到关单',
  materials: '库存水位与安全库存对照',
  trace: '按工单号查报工与质检记录',
};

// 工具：防抖、骨架屏、空状态
function debounce(fn, ms = 220) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
const skRows = (cols, rows = 5) => Array.from({ length: rows }, () => `<tr class="sk-row">${'<td><span class="sk"></span></td>'.repeat(cols)}</tr>`).join('');
const skKpis = (n = 4) => Array.from({ length: n }, () => '<div class="kpi sk-card"><span class="sk sk-line"></span><span class="sk sk-big"></span></div>').join('');
const empty = (title, hint) => `<div class="empty"><div class="empty-mark">—</div><div><b>${esc(title)}</b><p class="muted">${esc(hint)}</p></div></div>`;

// 表单内联校验：msg 为空即通过
function fieldError(el, msg) {
  const row = el.closest('.form-row');
  if (!row) return !msg;
  let err = row.querySelector('.form-err');
  if (!err) { err = document.createElement('span'); err.className = 'form-err'; row.appendChild(err); }
  err.textContent = msg || '';
  row.classList.toggle('invalid', !!msg);
  return !msg;
}

function toast(msg, err) {
  const t = $('toast');
  t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.classList.remove('hidden');
  clearTimeout(t._t); t._t = setTimeout(() => t.classList.add('hidden'), 2400);
}

async function api(path, opts = {}) {
  const r = await fetch(path, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(S.token ? { Authorization: 'Bearer ' + S.token } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { logout(); throw new Error(j.error || '登录已过期'); }
  if (!r.ok) throw new Error(j.error || '请求失败');
  return j;
}

function logout() {
  localStorage.removeItem('mes_token'); S.token = ''; S.user = null;
  $('appView').classList.add('hidden'); $('loginView').classList.remove('hidden');
}

function can(perm) {
  const role = S.user?.role || '';
  if (role === 'admin') return true;
  const map = {
    leader: ['workorder:create', 'workorder:close', 'overview:read', 'material:read', 'material:adjust', 'trace:read', 'workorder:read'],
    operator: ['workorder:read', 'workorder:start', 'workorder:report', 'material:read'],
    quality: ['workorder:read', 'workorder:inspect', 'trace:read', 'material:read', 'overview:read'],
  };
  return (map[role] || []).includes(perm);
}

// ------------------------- 看板 -------------------------
async function renderDashboard() {
  if (!can('overview:read')) {
    $('kpis').innerHTML = '';
    $('statusChart').innerHTML = empty('当前角色没有看板权限', '换管理员 / 班组长 / 质量员账号登录即可查看');
    $('shortages').innerHTML = ''; $('defectTop').innerHTML = '';
    return;
  }
  $('kpis').innerHTML = skKpis(4);
  $('statusChart').innerHTML = '<span class="muted">加载中…</span>';
  $('shortages').innerHTML = ''; $('defectTop').innerHTML = '';
  const d = await api('/api/overview');

  const warn = d.defectRate > 5;
  $('kpis').innerHTML = [
    { l: '工单总数', v: d.total, u: '张', s: '在制与已完工合计' },
    { l: '计划产量', v: d.planQty, u: '件', s: '按工单计划累计' },
    { l: '完成率', v: d.completionRate, u: '%', s: '良品 / 计划' },
    { l: '不良率', v: d.defectRate, u: '%', s: `不良 ${d.defectQty} 件`, warn },
  ].map((k) => `<div class="kpi${k.warn ? ' warn' : ''}"><div class="label">${k.l}</div><div class="value">${esc(k.v)}<small>${k.u}</small></div><div class="sub">${esc(k.s)}</div></div>`).join('');

  const entries = Object.entries(d.byStatus);
  const max = Math.max(1, ...entries.map(([, n]) => n));
  $('statusChart').innerHTML = entries.map(([st, n]) => `<div class="bar-row"><span class="name">${esc(st)}</span><span class="track"><i class="bar" style="width:${(n / max) * 100}%"></i></span><span class="num">${n}</span></div>`).join('')
    || empty('还没有工单', '新建一张工单后这里会出现状态分布');

  const sh = d.shortages;
  $('shortages').innerHTML = sh.length
    ? `<table><thead><tr><th>物料</th><th>当前</th><th>安全库存</th><th>缺口</th></tr></thead><tbody>${sh.map((m) => `<tr><td>${esc(m.name)}<div class="muted">${esc(m.code)}</div></td><td class="low">${m.stock}</td><td>${m.safetyStock}</td><td class="low">-${m.gap}</td></tr>`).join('')}</tbody></table>`
    : empty('库存充足', '所有物料都在安全库存以上');

  const dt = Object.entries(d.defectTop).sort((a, b) => b[1] - a[1]);
  const names = { 'D-01': '表面划伤', 'D-02': '装配错位', 'D-03': '电气不良', 'D-04': '尺寸超差' };
  const maxD = Math.max(1, ...dt.map(([, n]) => n));
  $('defectTop').innerHTML = dt.length
    ? dt.map(([c, n]) => `<div class="bar-row"><span class="name">${esc(names[c] || c)}</span><span class="track"><i class="bar danger" style="width:${(n / maxD) * 100}%"></i></span><span class="num">${n}</span></div>`).join('')
    : empty('暂无不良记录', '报工登记不良后按原因累计');
}

// ------------------------- 工单 -------------------------
async function renderWorkorders() {
  const qs = new URLSearchParams({ q: S.woFilter.q, status: S.woFilter.status }).toString();
  if (S.woFirst) $('woTable').innerHTML = skRows(9, 6);
  const d = await api('/api/workorders?' + qs);
  S.woFirst = false;
  $('woStatus').innerHTML = '<option value="">全部状态</option>' + d.statuses.map((s) => `<option ${s === S.woFilter.status ? 'selected' : ''}>${s}</option>`).join('');
  $('newWoBtn').classList.toggle('hidden', !can('workorder:create'));
  $('woTable').innerHTML = `<thead><tr><th>工单号</th><th>产品</th><th>产线</th><th>计划</th><th>已报工</th><th>进度</th><th>交期</th><th>状态</th><th>操作</th></tr></thead><tbody>` +
    (d.items.map((w) => {
      const done = w.goodQty + w.defectQty;
      const pct = Math.min(100, Math.round((done / w.qty) * 100));
      const ops = [];
      if (w.status === '待生产' && can('workorder:start')) ops.push(`<button class="btn sm" data-act="start" data-id="${w.id}">开工</button>`);
      if (w.status === '生产中' && can('workorder:report')) ops.push(`<button class="btn sm" data-act="report" data-id="${w.id}">报工</button>`);
      if (w.status === '待检' && can('workorder:inspect')) ops.push(`<button class="btn sm" data-act="inspect" data-id="${w.id}">质检</button>`);
      if (!['已关闭'].includes(w.status) && can('workorder:close')) ops.push(`<button class="btn sm" data-act="close" data-id="${w.id}">关闭</button>`);
      ops.push(`<button class="btn sm" data-act="detail" data-id="${w.id}">详情</button>`);
      return `<tr><td><b>${esc(w.id)}</b></td><td>${esc(w.productName)}<div class="muted">${esc(w.productCode)}</div></td><td>${esc(w.line)}</td><td>${w.qty}</td><td>${done}<div class="muted">良 ${w.goodQty} / 不良 ${w.defectQty}</div></td><td><div class="progress"><i style="width:${pct}%"></i></div></td><td>${esc(w.dueDate)}</td><td><span class="badge ${STATUS_CLASS[w.status] || ''}">${esc(w.status)}</span></td><td>${ops.join('')}</td></tr>`;
    }).join('') || `<tr><td colspan="9">${empty('没有符合条件的工单', '换个关键词，或把状态筛回“全部状态”')}</td></tr>`) + '</tbody>';
}

function openModal(title, html) {
  $('modalTitle').textContent = title; $('modalBody').innerHTML = html; $('modal').classList.remove('hidden');
}
function closeModal() { $('modal').classList.add('hidden'); }

function modalCreateOrder() {
  openModal('新建工单', `
    <div class="form-row"><label for="f_code">产品编码</label><input id="f_code" placeholder="如 JC-LD-200" autocomplete="off"></div>
    <div class="form-row"><label for="f_name">产品名称</label><input id="f_name" placeholder="如 电动推杆总成 LD-200" autocomplete="off"></div>
    <div class="form-row"><label for="f_qty">计划数量</label><input id="f_qty" type="number" min="1" step="1" value="100"></div>
    <div class="form-row"><label for="f_line">产线</label><select id="f_line"><option>A1 装配线</option><option>A2 装配线</option><option>B1 装配线</option></select></div>
    <div class="form-row"><label for="f_due">交期</label><input id="f_due" type="date"></div>
    <div class="modal-actions"><button class="btn" onclick="closeModal()">取消</button><button class="btn primary" id="f_save">创建</button></div>`);
  $('f_due').valueAsDate = new Date(Date.now() + 3 * 86400000);
  $('f_save').onclick = async () => {
    const code = $('f_code').value.trim();
    const name = $('f_name').value.trim();
    const qty = Number($('f_qty').value);
    const okCode = fieldError($('f_code'), code ? '' : '请填写产品编码');
    const okName = fieldError($('f_name'), name ? '' : '请填写产品名称');
    const okQty = fieldError($('f_qty'), Number.isInteger(qty) && qty > 0 ? '' : '计划数量需为正整数');
    if (!(okCode && okName && okQty)) return;
    const btn = $('f_save'); btn.disabled = true;
    try {
      await api('/api/workorders', { method: 'POST', body: { productCode: code, productName: name, qty, line: $('f_line').value, dueDate: $('f_due').value } });
      closeModal(); toast('工单已创建'); renderWorkorders();
    } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
  };
}

function modalReport(id, wo) {
  const remain = Math.max(0, wo.qty - wo.goodQty);
  const defectOpts = ['D-01', 'D-02', 'D-03', 'D-04'].map((c) => `<option value="${c}">${c}</option>`).join('');
  openModal('报工 · ' + id, `
    <div class="form-row"><label for="f_good">合格数量（本单还能报 ${remain} 件）</label><input id="f_good" type="number" min="0" step="1" value="0"></div>
    <div class="form-row"><label for="f_defect">不良数量</label><input id="f_defect" type="number" min="0" step="1" value="0"></div>
    <div class="form-row"><label for="f_code">不良原因代码</label><select id="f_code"><option value="">无</option>${defectOpts}</select></div>
    <div class="form-row"><label for="f_remark">备注</label><textarea id="f_remark" placeholder="选填，例如：装配工位 2 发现"></textarea></div>
    <div class="modal-actions"><button class="btn" onclick="closeModal()">取消</button><button class="btn primary" id="f_save">提交报工</button></div>`);
  $('f_save').onclick = async () => {
    const good = Number($('f_good').value);
    const defect = Number($('f_defect').value);
    const code = $('f_code').value;
    if (!(good >= 0 && defect >= 0)) { toast('数量需为非负整数', true); return; }
    if (good + defect <= 0) { fieldError($('f_good'), '合格数与不良数不能同时为 0'); return; }
    if (!fieldError($('f_good'), good <= remain ? '' : `最多只能报 ${remain} 件`)) return;
    if (!fieldError($('f_defect'), '')) return;
    if (!fieldError($('f_code'), defect > 0 && !code ? '有不良件必须选原因代码' : '')) return;
    const btn = $('f_save'); btn.disabled = true;
    try {
      await api(`/api/workorders/${encodeURIComponent(id)}/report`, { method: 'POST', body: { goodQty: good, defectQty: defect, defectCode: code, remark: $('f_remark').value } });
      closeModal(); toast('报工已提交'); renderWorkorders();
    } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
  };
}

function modalInspect(id) {
  openModal('质检 · ' + id, `
    <div class="form-row"><label for="f_res">质检结论</label><select id="f_res"><option value="pass">合格放行</option><option value="reject">不合格退回返工</option></select></div>
    <div class="form-row"><label for="f_remark">备注</label><textarea id="f_remark" placeholder="选填，退回返工建议写清原因"></textarea></div>
    <div class="modal-actions"><button class="btn" onclick="closeModal()">取消</button><button class="btn primary" id="f_save">提交质检</button></div>`);
  $('f_save').onclick = async () => {
    const btn = $('f_save'); btn.disabled = true;
    try {
      await api(`/api/workorders/${encodeURIComponent(id)}/inspect`, { method: 'POST', body: { result: $('f_res').value, remark: $('f_remark').value } });
      closeModal(); toast('质检已提交'); renderWorkorders();
    } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
  };
}

async function modalDetail(id) {
  openModal('工单详情 · ' + id, '<span class="muted">加载中…</span>');
  let d;
  try { d = await api('/api/trace/' + encodeURIComponent(id)); }
  catch (e) { $('modalBody').innerHTML = empty('读不到这张工单', e.message); return; }
  $('modalBody').innerHTML = `
    <div class="trace-head"><span>产品：<b>${esc(d.productName)}</b></span><span>状态：${esc(d.status)}</span><span>良品 ${d.summary.goodQty} / 不良 ${d.summary.defectQty}</span></div>
    <h4 class="subhead">报工记录</h4>
    ${d.reports.length ? `<table><thead><tr><th>时间</th><th>合格</th><th>不良</th><th>原因</th><th>备注</th></tr></thead><tbody>${d.reports.map((r) => `<tr><td>${new Date(r.at).toLocaleString()}</td><td>${r.goodQty}</td><td>${r.defectQty}</td><td>${esc(r.defectCode || '-')}</td><td>${esc(r.remark || '-')}</td></tr>`).join('')}</tbody></table>` : empty('还没有报工记录', '开工后由操作工在列表里提交报工')}
    <h4 class="subhead">质检记录</h4>
    ${d.inspections.length ? `<table><thead><tr><th>时间</th><th>结论</th><th>检验员</th><th>备注</th></tr></thead><tbody>${d.inspections.map((i) => `<tr><td>${new Date(i.at).toLocaleString()}</td><td>${i.result === 'pass' ? '合格' : '不合格'}</td><td>${esc(i.inspector)}</td><td>${esc(i.remark || '-')}</td></tr>`).join('')}</tbody></table>` : empty('还没有质检记录', '待检状态下质量员才能提交质检')}
    <div class="modal-actions"><button class="btn primary" onclick="closeModal()">关闭</button></div>`;
}

// ------------------------- 物料 -------------------------
async function renderMaterials() {
  if (S.matFirst) $('matTable').innerHTML = skRows(6, 6);
  const d = await api('/api/materials');
  S.matFirst = false;
  const canAdjust = can('material:adjust');
  $('matTable').innerHTML = `<thead><tr><th>物料编码</th><th>物料名称</th><th>库位</th><th>当前库存</th><th>安全库存</th><th>状态</th>${canAdjust ? '<th>操作</th>' : ''}</tr></thead><tbody>` +
    (d.items.map((m) => `<tr><td>${esc(m.code)}</td><td>${esc(m.name)}</td><td>${esc(m.location)}</td><td class="${m.stock < m.safetyStock ? 'low' : ''}">${m.stock} ${esc(m.unit)}</td><td>${m.safetyStock}</td><td>${m.stock < m.safetyStock ? '<span class="badge s4">低于安全库存</span>' : '<span class="badge s3">正常</span>'}</td>${canAdjust ? `<td><button class="btn sm" data-mat="${m.code}">出入库</button></td>` : ''}</tr>`).join('')
      || `<tr><td colspan="7">${empty('暂无物料', '检查 data/db.json 的种子数据是否生成')}</td></tr>`) + '</tbody>';
}

function modalAdjust(code, name) {
  openModal('库存调整 · ' + name, `
    <div class="form-row"><label for="f_delta">调整数量（正数入库 / 负数出库）</label><input id="f_delta" type="number" step="1" value="100"></div>
    <div class="modal-actions"><button class="btn" onclick="closeModal()">取消</button><button class="btn primary" id="f_save">确认</button></div>`);
  $('f_save').onclick = async () => {
    const delta = Number($('f_delta').value);
    if (!fieldError($('f_delta'), Number.isInteger(delta) && delta !== 0 ? '' : '调整数量需为非零整数')) return;
    const btn = $('f_save'); btn.disabled = true;
    try {
      await api(`/api/materials/${encodeURIComponent(code)}/adjust`, { method: 'POST', body: { delta } });
      closeModal(); toast('库存已更新'); renderMaterials();
    } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
  };
}

// ------------------------- 追溯 -------------------------
async function doTrace() {
  const id = $('traceInput').value.trim();
  if (!id) { $('traceInput').focus(); return; }
  $('traceResult').innerHTML = '<span class="muted">查询中…</span>';
  try {
    const d = await api('/api/trace/' + encodeURIComponent(id));
    $('traceResult').innerHTML = `
      <div class="trace-head"><span>工单：<b>${esc(d.orderNo)}</b></span><span>产品：${esc(d.productName)}</span><span>产线：${esc(d.line)}</span><span>状态：${esc(d.status)}</span><span>良品 ${d.summary.goodQty} / 不良 ${d.summary.defectQty}</span></div>
      <table><thead><tr><th>报工时间</th><th>合格</th><th>不良</th><th>原因</th><th>备注</th><th>操作人</th></tr></thead><tbody>${d.reports.map((r) => `<tr><td>${new Date(r.at).toLocaleString()}</td><td>${r.goodQty}</td><td>${r.defectQty}</td><td>${esc(r.defectCode || '-')}</td><td>${esc(r.remark || '-')}</td><td>${esc(r.operator)}</td></tr>`).join('') || `<tr><td colspan="6">${empty('没有报工记录', '这张工单还没有人提交过报工')}</td></tr>`}</tbody></table>`;
  } catch (e) { $('traceResult').innerHTML = empty('没有查到这张工单', `${id} 不存在，或已被关闭归档`); }
}

// ------------------------- 视图切换 -------------------------
const VIEWS = { dashboard: ['生产看板', renderDashboard], workorders: ['工单管理', renderWorkorders], materials: ['物料库存', renderMaterials], trace: ['质量追溯', async () => {}] };
async function switchView(v) {
  S.view = v;
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  for (const k of Object.keys(VIEWS)) $('view' + k[0].toUpperCase() + k.slice(1)).classList.toggle('hidden', k !== v);
  $('viewTitle').textContent = VIEWS[v][0];
  if ($('topSub')) $('topSub').textContent = VIEW_SUB[v] || '';
  try { await VIEWS[v][1](); } catch (e) { toast(e.message, true); }
}

function bindEvents() {
  $('loginForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api('/api/login', { method: 'POST', body: { username: $('username').value, password: $('password').value } });
      S.token = r.token; localStorage.setItem('mes_token', r.token); S.user = r.user;
      enterApp();
    } catch (err) { toast(err.message, true); }
  };
  document.querySelectorAll('.chip').forEach((c) => c.onclick = () => { $('username').value = c.dataset.u; $('password').value = c.dataset.p; $('loginForm').requestSubmit(); });
  $('logoutBtn').onclick = logout;
  document.querySelectorAll('.nav-item[data-view]').forEach((b) => b.onclick = () => switchView(b.dataset.view));
  if ($('monitorNav')) $('monitorNav').onclick = () => {
    const host = location.hostname || '127.0.0.1';
    window.open(`http://${host}:3000/d/mes-overview?orgId=1&kiosk`, '_blank', 'noopener');
  };
  $('newWoBtn').onclick = modalCreateOrder;
  const applyWoFilter = debounce(() => renderWorkorders().catch((e) => toast(e.message, true)));
  $('woSearch').oninput = (e) => { S.woFilter.q = e.target.value; applyWoFilter(); };
  $('woStatus').onchange = (e) => { S.woFilter.status = e.target.value; renderWorkorders(); };
  $('woTable').onclick = async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const id = b.dataset.id; const act = b.dataset.act;
    if (act === 'detail') return modalDetail(id);
    if (act === 'report') { const d = await api('/api/workorders?' + new URLSearchParams({ q: id }).toString()); const wo = d.items.find((w) => w.id === id); return modalReport(id, wo || { qty: 0, goodQty: 0 }); }
    if (act === 'inspect') return modalInspect(id);
    if (act === 'start' || act === 'close') {
      try { await api(`/api/workorders/${encodeURIComponent(id)}/${act}`, { method: 'POST', body: {} }); toast(act === 'start' ? '已开工' : '工单已关闭'); renderWorkorders(); }
      catch (err) { toast(err.message, true); }
    }
  };
  $('matTable').onclick = (e) => {
    const b = e.target.closest('button[data-mat]'); if (!b) return;
    const row = b.closest('tr'); modalAdjust(b.dataset.mat, row.children[1].textContent);
  };
  $('traceBtn').onclick = doTrace;
  $('traceInput').onkeydown = (e) => { if (e.key === 'Enter') doTrace(); };
  $('modal').onclick = (e) => { if (e.target.id === 'modal') closeModal(); };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
  setInterval(() => { $('clock').textContent = new Date().toLocaleString(); }, 1000);
}

async function enterApp() {
  $('loginView').classList.add('hidden'); $('appView').classList.remove('hidden');
  $('userName').textContent = S.user.displayName; $('userRole').textContent = ROLE_NAME[S.user.role] || S.user.role;
  if ($('userAvatar')) $('userAvatar').textContent = ROLE_INITIAL[S.user.role] || '用';
  document.querySelector('.nav-item[data-view="dashboard"]').style.display = can('overview:read') ? '' : 'none';
  document.querySelector('.nav-item[data-view="trace"]').style.display = can('trace:read') ? '' : 'none';
  await switchView(can('overview:read') ? 'dashboard' : 'workorders');
}

async function boot() {
  bindEvents();
  if (S.token) {
    try { const r = await api('/api/me'); S.user = r.user; return enterApp(); } catch { /* 会话失效则回登录页 */ }
  }
  $('loginView').classList.remove('hidden');
}

window.closeModal = closeModal;
boot();
