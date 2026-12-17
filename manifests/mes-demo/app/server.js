'use strict';
/**
 * 企业版 MES 演示系统（零依赖，Node 22+）
 * 启动：node server.js   （默认端口 8788，可用 PORT 覆盖）
 *
 * 模块：工单管理 / 报工与不良登记 / 质检放行 / 物料库存 / 质量追溯 / 看板统计 / RBAC 登录
 * 数据：data/db.json（首次启动自动写入种子数据）
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 8788);
const ROOT = __dirname;
const PUBLIC_DIR = process.env.PUBLIC_DIR ? path.resolve(process.env.PUBLIC_DIR) : path.join(ROOT, 'public');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

// ---------------------------------------------------------------------------
// 存储层
// ---------------------------------------------------------------------------
function hashPassword(pw, salt) {
  return crypto.createHash('sha256').update(salt + ':' + pw).digest('hex');
}

function seedDb() {
  const now = Date.now();
  const mk = (username, password, role, displayName) => {
    const salt = crypto.randomBytes(8).toString('hex');
    return { username, salt, passwordHash: hashPassword(password, salt), role, displayName };
  };
  const iso = (daysFromNow) => new Date(now + daysFromNow * 86400000).toISOString().slice(0, 10);
  return {
    users: [
      mk('admin', 'admin123', 'admin', '系统管理员'),
      mk('leader', 'leader123', 'leader', '产线班组长'),
      mk('operator', 'op123', 'operator', '操作工'),
      mk('quality', 'qa123', 'quality', '质量员'),
    ],
    workorders: [
      { id: 'WO-20261215-001', productCode: 'JC-LD-100', productName: '电动推杆总成 LD-100', qty: 500, goodQty: 0, defectQty: 0,
        line: 'A1 装配线', dueDate: iso(2), status: '待生产', reports: [], inspections: [], createdAt: now },
      { id: 'WO-20261215-002', productCode: 'JC-SH-220', productName: '遮阳电机 SH-220', qty: 300, goodQty: 120, defectQty: 5,
        line: 'A2 装配线', dueDate: iso(1), status: '生产中', reports: [
          { id: 'R-0001', goodQty: 120, defectQty: 5, defectCode: 'D-01', remark: '外壳划伤', operator: 'operator', at: now - 3600000 },
        ], inspections: [], createdAt: now - 7200000 },
      { id: 'WO-20261215-003', productCode: 'JC-LF-015', productName: '线性驱动 LF-015', qty: 200, goodQty: 200, defectQty: 0,
        line: 'B1 装配线', dueDate: iso(0), status: '待检', reports: [
          { id: 'R-0002', goodQty: 200, defectQty: 0, defectCode: '', remark: '', operator: 'operator', at: now - 1800000 },
        ], inspections: [], createdAt: now - 10800000 },
    ],
    materials: [
      { code: 'M-001', name: '直流电机 24V', unit: '台', stock: 1200, safetyStock: 300, location: 'A-01-02' },
      { code: 'M-002', name: 'PA66+33% 齿轮', unit: '个', stock: 260, safetyStock: 400, location: 'A-02-01' },
      { code: 'M-003', name: '铝型材 6063 外壳', unit: '根', stock: 880, safetyStock: 200, location: 'B-01-03' },
      { code: 'M-004', name: '控制板 PCB-A3', unit: '块', stock: 150, safetyStock: 300, location: 'C-03-01' },
    ],
    defectCodes: [
      { code: 'D-01', name: '表面划伤' },
      { code: 'D-02', name: '装配错位' },
      { code: 'D-03', name: '电气不良' },
      { code: 'D-04', name: '尺寸超差' },
    ],
  };
}

function loadDb() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    const db = seedDb();
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
    return db;
  }
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}

let db = loadDb();
function saveDb() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
}

// ---------------------------------------------------------------------------
// 会话与鉴权（内存会话，服务重启后需重新登录）
// ---------------------------------------------------------------------------
const sessions = new Map(); // token -> { username, role, displayName }
const ROLE_PERMS = {
  admin: ['*'],
  leader: ['workorder:create', 'workorder:close', 'overview:read', 'material:read', 'material:adjust', 'trace:read', 'workorder:read'],
  operator: ['workorder:read', 'workorder:start', 'workorder:report', 'material:read'],
  quality: ['workorder:read', 'workorder:inspect', 'trace:read', 'material:read', 'overview:read'],
};
function can(role, perm) {
  const perms = ROLE_PERMS[role] || [];
  return perms.includes('*') || perms.includes(perm);
}

function login(username, password) {
  const user = db.users.find((u) => u.username === username);
  if (!user) return null;
  if (hashPassword(password, user.salt) !== user.passwordHash) return null;
  const token = crypto.randomBytes(24).toString('hex');
  const session = { username: user.username, role: user.role, displayName: user.displayName };
  sessions.set(token, session);
  return { token, user: session };
}

function currentUser(req) {
  const header = req.headers['authorization'] || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  return sessions.get(token) || null;
}

// ---------------------------------------------------------------------------
// 业务逻辑（纯函数，便于单测）
// ---------------------------------------------------------------------------
function newOrderNo() {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const prefix = `WO-${ymd}-`;
  const seq = db.workorders.filter((w) => w.id.startsWith(prefix)).length + 1;
  return prefix + String(seq).padStart(3, '0');
}

function createWorkOrder(input, actor) {
  const productCode = String(input.productCode || '').trim();
  const productName = String(input.productName || '').trim();
  const qty = Number(input.qty);
  const line = String(input.line || 'A1 装配线').trim();
  if (!productCode || !productName) return { error: '产品编码和产品名称不能为空' };
  if (!Number.isInteger(qty) || qty <= 0) return { error: '计划数量必须为正整数' };
  if (!input.dueDate) return { error: '交期不能为空' };
  const wo = {
    id: newOrderNo(), productCode, productName, qty, goodQty: 0, defectQty: 0, line,
    dueDate: String(input.dueDate).slice(0, 10), status: '待生产', reports: [], inspections: [],
    createdAt: Date.now(), createdBy: actor.username,
  };
  db.workorders.unshift(wo);
  saveDb();
  business.created += 1;
  return { workorder: wo };
}

function startWorkOrder(id) {
  const wo = db.workorders.find((w) => w.id === id);
  if (!wo) return { error: '工单不存在', status: 404 };
  if (wo.status !== '待生产') return { error: `当前状态「${wo.status}」不能开工`, status: 409 };
  wo.status = '生产中';
  saveDb();
  return { workorder: wo };
}

function reportWork(id, input, actor) {
  const wo = db.workorders.find((w) => w.id === id);
  if (!wo) return { error: '工单不存在', status: 404 };
  if (wo.status !== '生产中') return { error: `当前状态「${wo.status}」不能报工`, status: 409 };
  const goodQty = Number(input.goodQty) || 0;
  const defectQty = Number(input.defectQty) || 0;
  if (!Number.isInteger(goodQty) || !Number.isInteger(defectQty) || goodQty < 0 || defectQty < 0) {
    return { error: '合格数与不良数必须为非负整数' };
  }
  if (goodQty + defectQty <= 0) return { error: '合格数与不良数不能同时为 0' };
  if (defectQty > 0 && !input.defectCode) return { error: '有不良品时必须选择不良原因代码' };
  const remaining = wo.qty - wo.goodQty;
  if (goodQty > remaining) return { error: `报工合格数 ${goodQty} 超过剩余计划数 ${remaining}` };
  const report = {
    id: 'R-' + String(Date.now()).slice(-6) + Math.floor(Math.random() * 90 + 10),
    goodQty, defectQty, defectCode: defectQty > 0 ? String(input.defectCode) : '',
    remark: String(input.remark || '').slice(0, 200), operator: actor.username, at: Date.now(),
  };
  wo.reports.push(report);
  wo.goodQty += goodQty;
  wo.defectQty += defectQty;
  if (wo.goodQty >= wo.qty) wo.status = '待检';
  saveDb();
  business.reports += 1;
  return { workorder: wo, report };
}

function inspectWork(id, input, actor) {
  const wo = db.workorders.find((w) => w.id === id);
  if (!wo) return { error: '工单不存在', status: 404 };
  if (wo.status !== '待检') return { error: `当前状态「${wo.status}」不能质检`, status: 409 };
  const result = input.result === 'pass' ? 'pass' : input.result === 'reject' ? 'reject' : '';
  if (!result) return { error: '质检结果必须为 pass 或 reject' };
  const insp = { result, remark: String(input.remark || '').slice(0, 200), inspector: actor.username, at: Date.now() };
  wo.inspections.push(insp);
  wo.status = result === 'pass' ? '已完工' : '返工中';
  saveDb();
  if (result === 'pass') business.inspectionsPass += 1;
  else business.inspectionsReject += 1;
  return { workorder: wo, inspection: insp };
}

function closeWorkOrder(id) {
  const wo = db.workorders.find((w) => w.id === id);
  if (!wo) return { error: '工单不存在', status: 404 };
  if (!['已完工', '返工中', '待检'].includes(wo.status)) return { error: `当前状态「${wo.status}」不能关闭`, status: 409 };
  wo.status = '已关闭';
  wo.closedAt = Date.now();
  saveDb();
  return { workorder: wo };
}

function adjustMaterial(code, input) {
  const m = db.materials.find((x) => x.code === code);
  if (!m) return { error: '物料不存在', status: 404 };
  const delta = Number(input.delta);
  if (!Number.isInteger(delta) || delta === 0) return { error: '调整数量必须为非零整数' };
  if (m.stock + delta < 0) return { error: '库存不足，不能扣减为负数' };
  m.stock += delta;
  saveDb();
  business.adjustments += 1;
  return { material: m };
}

function overview() {
  const total = db.workorders.length;
  const byStatus = {};
  for (const w of db.workorders) byStatus[w.status] = (byStatus[w.status] || 0) + 1;
  const planQty = db.workorders.reduce((s, w) => s + w.qty, 0);
  const goodQty = db.workorders.reduce((s, w) => s + w.goodQty, 0);
  const defectQty = db.workorders.reduce((s, w) => s + w.defectQty, 0);
  const produced = goodQty + defectQty;
  const defectRate = produced > 0 ? +(defectQty / produced * 100).toFixed(2) : 0;
  const completionRate = planQty > 0 ? +(goodQty / planQty * 100).toFixed(2) : 0;
  const shortages = db.materials.filter((m) => m.stock < m.safetyStock).map((m) => ({
    code: m.code, name: m.name, stock: m.stock, safetyStock: m.safetyStock, gap: m.safetyStock - m.stock,
  }));
  const defectTop = {};
  for (const w of db.workorders) for (const r of w.reports) if (r.defectQty > 0) defectTop[r.defectCode] = (defectTop[r.defectCode] || 0) + r.defectQty;
  return { total, byStatus, planQty, goodQty, defectQty, defectRate, completionRate, shortages, defectTop };
}

function trace(orderNo) {
  const wo = db.workorders.find((w) => w.id === orderNo);
  if (!wo) return null;
  return {
    orderNo: wo.id, productCode: wo.productCode, productName: wo.productName, qty: wo.qty,
    line: wo.line, status: wo.status, dueDate: wo.dueDate,
    reports: wo.reports, inspections: wo.inspections,
    summary: { goodQty: wo.goodQty, defectQty: wo.defectQty },
  };
}

// ---------------------------------------------------------------------------
// Prometheus 指标（零依赖实现：进程内计数 + /metrics 文本暴露）
// ---------------------------------------------------------------------------
const HTTP_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];
const STARTED_AT = Date.now();
const metrics = {
  inFlight: 0,
  requests: new Map(), // "method|route|status" -> count
  durations: new Map(), // "method|route" -> { sum, count, buckets: number[] }
};
// 业务事件计数（进程内累计，重启归零；库存/工单的当前值走 scrape 时实时计算）
const business = { created: 0, reports: 0, inspectionsPass: 0, inspectionsReject: 0, adjustments: 0 };

// 把带 ID 的路径收敛成固定模板，避免 Prometheus 标签基数爆炸
function routeKey(pathname) {
  const p = pathname
    .replace(/^\/api\/workorders\/[^/]+\/(start|report|inspect|close)$/, '/api/workorders/:id/$1')
    .replace(/^\/api\/materials\/[^/]+\/adjust$/, '/api/materials/:code/adjust')
    .replace(/^\/api\/trace\/[^/]+$/, '/api/trace/:orderNo');
  if (p === '/metrics') return '/metrics';
  if (p === '/') return '/index.html';
  return p;
}

function recordRequest(method, route, status, seconds) {
  const key = `${method}|${route}|${status}`;
  metrics.requests.set(key, (metrics.requests.get(key) || 0) + 1);
  const dk = `${method}|${route}`;
  let d = metrics.durations.get(dk);
  if (!d) {
    d = { sum: 0, count: 0, buckets: new Array(HTTP_BUCKETS.length).fill(0) };
    metrics.durations.set(dk, d);
  }
  d.sum += seconds;
  d.count += 1;
  for (let i = 0; i < HTTP_BUCKETS.length; i += 1) if (seconds <= HTTP_BUCKETS[i]) d.buckets[i] += 1;
}

function escLabel(v) {
  return String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function fmt(n) {
  return Number.isFinite(n) ? String(n) : '0';
}

// 当前业务状态：scrape 时从内存 db 里现算，始终和页面看板一致
function businessMetrics(src) {
  const byStatus = {};
  for (const w of src.workorders) byStatus[w.status] = (byStatus[w.status] || 0) + 1;
  const statuses = ['待生产', '生产中', '待检', '已完工', '返工中', '已关闭'];
  const planQty = src.workorders.reduce((s, w) => s + w.qty, 0);
  const goodQty = src.workorders.reduce((s, w) => s + w.goodQty, 0);
  const defectQty = src.workorders.reduce((s, w) => s + w.defectQty, 0);
  const produced = goodQty + defectQty;
  const reports = src.workorders.reduce((s, w) => s + w.reports.length, 0);
  const lowStock = src.materials.filter((m) => m.stock < m.safetyStock);
  return { statuses, byStatus, planQty, goodQty, defectQty, produced, reports, lowStock };
}

function renderMetrics(src) {
  const lines = [];
  const push = (s) => lines.push(s);
  const u = (Date.now() - STARTED_AT) / 1000;

  push('# HELP mes_build_info MES 服务构建信息');
  push('# TYPE mes_build_info gauge');
  push(`mes_build_info{service="mes-demo"} 1`);
  push('# HELP mes_uptime_seconds 进程运行秒数');
  push('# TYPE mes_uptime_seconds gauge');
  push(`mes_uptime_seconds ${fmt(u)}`);

  push('# HELP mes_http_in_flight_requests 正在处理的请求数');
  push('# TYPE mes_http_in_flight_requests gauge');
  push(`mes_http_in_flight_requests ${fmt(metrics.inFlight)}`);

  push('# HELP mes_http_requests_total HTTP 请求总数');
  push('# TYPE mes_http_requests_total counter');
  for (const [k, v] of metrics.requests) {
    const [method, route, status] = k.split('|');
    push(`mes_http_requests_total{method="${escLabel(method)}",route="${escLabel(route)}",status="${escLabel(status)}"} ${fmt(v)}`);
  }

  push('# HELP mes_http_request_duration_seconds HTTP 请求耗时（秒）');
  push('# TYPE mes_http_request_duration_seconds histogram');
  for (const [k, d] of metrics.durations) {
    const [method, route] = k.split('|');
    const lbl = `method="${escLabel(method)}",route="${escLabel(route)}"`;
    for (let i = 0; i < HTTP_BUCKETS.length; i += 1) {
      push(`mes_http_request_duration_seconds_bucket{${lbl},le="${HTTP_BUCKETS[i]}"} ${fmt(d.buckets[i])}`);
    }
    push(`mes_http_request_duration_seconds_bucket{${lbl},le="+Inf"} ${fmt(d.count)}`);
    push(`mes_http_request_duration_seconds_sum{${lbl}} ${d.sum.toFixed(6)}`);
    push(`mes_http_request_duration_seconds_count{${lbl}} ${fmt(d.count)}`);
  }

  const b = businessMetrics(src);
  push('# HELP mes_work_orders 各状态工单数');
  push('# TYPE mes_work_orders gauge');
  for (const s of b.statuses) push(`mes_work_orders{status="${escLabel(s)}"} ${fmt(b.byStatus[s] || 0)}`);
  push('# HELP mes_work_orders_total 工单总数');
  push('# TYPE mes_work_orders_total gauge');
  push(`mes_work_orders_total ${fmt(src.workorders.length)}`);
  push('# HELP mes_work_order_plan_qty 计划数量合计');
  push('# TYPE mes_work_order_plan_qty gauge');
  push(`mes_work_order_plan_qty ${fmt(b.planQty)}`);
  push('# HELP mes_work_order_good_qty 合格数量合计');
  push('# TYPE mes_work_order_good_qty gauge');
  push(`mes_work_order_good_qty ${fmt(b.goodQty)}`);
  push('# HELP mes_work_order_defect_qty 不良数量合计');
  push('# TYPE mes_work_order_defect_qty gauge');
  push(`mes_work_order_defect_qty ${fmt(b.defectQty)}`);
  push('# HELP mes_quality_defect_rate_ratio 不良率（0-1）');
  push('# TYPE mes_quality_defect_rate_ratio gauge');
  push(`mes_quality_defect_rate_ratio ${b.produced > 0 ? (b.defectQty / b.produced).toFixed(6) : '0'}`);
  push('# HELP mes_production_completion_rate_ratio 计划完成率（0-1）');
  push('# TYPE mes_production_completion_rate_ratio gauge');
  push(`mes_production_completion_rate_ratio ${b.planQty > 0 ? (b.goodQty / b.planQty).toFixed(6) : '0'}`);
  push('# HELP mes_reports_total 报工记录数');
  push('# TYPE mes_reports_total gauge');
  push(`mes_reports_total ${fmt(b.reports)}`);
  push('# HELP mes_inventory_low_stock_items 低于安全库存的物料数');
  push('# TYPE mes_inventory_low_stock_items gauge');
  push(`mes_inventory_low_stock_items ${fmt(b.lowStock.length)}`);
  push('# HELP mes_inventory_stock 物料当前库存');
  push('# TYPE mes_inventory_stock gauge');
  push('# HELP mes_inventory_safety_stock 物料安全库存');
  push('# TYPE mes_inventory_safety_stock gauge');
  for (const m of src.materials) {
    push(`mes_inventory_stock{code="${escLabel(m.code)}",name="${escLabel(m.name)}",unit="${escLabel(m.unit)}"} ${fmt(m.stock)}`);
    push(`mes_inventory_safety_stock{code="${escLabel(m.code)}",name="${escLabel(m.name)}",unit="${escLabel(m.unit)}"} ${fmt(m.safetyStock)}`);
  }

  push('# HELP mes_workorders_created_total 新建工单次数');
  push('# TYPE mes_workorders_created_total counter');
  push(`mes_workorders_created_total ${fmt(business.created)}`);
  push('# HELP mes_reports_submitted_total 报工提交次数');
  push('# TYPE mes_reports_submitted_total counter');
  push(`mes_reports_submitted_total ${fmt(business.reports)}`);
  push('# HELP mes_inspections_total 质检次数（按结果）');
  push('# TYPE mes_inspections_total counter');
  push(`mes_inspections_total{result="pass"} ${fmt(business.inspectionsPass)}`);
  push(`mes_inspections_total{result="reject"} ${fmt(business.inspectionsReject)}`);
  push('# HELP mes_stock_adjustments_total 库存调整次数');
  push('# TYPE mes_stock_adjustments_total counter');
  push(`mes_stock_adjustments_total ${fmt(business.adjustments)}`);

  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// HTTP 层
// ---------------------------------------------------------------------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1024 * 1024) { reject(new Error('请求体过大')); req.destroy(); }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Forbidden'); }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('Not Found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

function requirePerm(req, res, perm) {
  const user = currentUser(req);
  if (!user) { sendJson(res, 401, { error: '未登录或登录已过期' }); return null; }
  if (perm && !can(user.role, perm)) { sendJson(res, 403, { error: '当前角色无权执行该操作' }); return null; }
  return user;
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;

  if (p === '/api/health' && method === 'GET') {
    return sendJson(res, 200, { status: 'ok', service: 'mes-demo', time: Date.now() });
  }

  if (p === '/api/login' && method === 'POST') {
    const body = await readBody(req);
    const r = login(String(body.username || ''), String(body.password || ''));
    if (!r) return sendJson(res, 401, { error: '用户名或密码错误' });
    return sendJson(res, 200, r);
  }

  if (p === '/api/me' && method === 'GET') {
    const user = requirePerm(req, res, null);
    if (!user) return;
    return sendJson(res, 200, { user });
  }

  if (p === '/api/overview' && method === 'GET') {
    if (!requirePerm(req, res, 'overview:read')) return;
    return sendJson(res, 200, overview());
  }

  if (p === '/api/workorders' && method === 'GET') {
    if (!requirePerm(req, res, 'workorder:read')) return;
    const status = url.searchParams.get('status');
    const kw = (url.searchParams.get('q') || '').trim().toLowerCase();
    let list = db.workorders;
    if (status) list = list.filter((w) => w.status === status);
    if (kw) list = list.filter((w) => (w.id + w.productCode + w.productName + w.line).toLowerCase().includes(kw));
    return sendJson(res, 200, { items: list, statuses: ['待生产', '生产中', '待检', '已完工', '返工中', '已关闭'] });
  }

  if (p === '/api/workorders' && method === 'POST') {
    const user = requirePerm(req, res, 'workorder:create');
    if (!user) return;
    const body = await readBody(req);
    const r = createWorkOrder(body, user);
    if (r.error) return sendJson(res, 400, r);
    return sendJson(res, 201, r);
  }

  let m = p.match(/^\/api\/workorders\/([^/]+)\/(start|report|inspect|close)$/);
  if (m && method === 'POST') {
    const id = decodeURIComponent(m[1]);
    const action = m[2];
    const perm = { start: 'workorder:start', report: 'workorder:report', inspect: 'workorder:inspect', close: 'workorder:close' }[action];
    const user = requirePerm(req, res, perm);
    if (!user) return;
    const body = await readBody(req);
    const r = action === 'start' ? startWorkOrder(id)
      : action === 'report' ? reportWork(id, body, user)
      : action === 'inspect' ? inspectWork(id, body, user)
      : closeWorkOrder(id);
    if (r.error) return sendJson(res, r.status || 400, r);
    return sendJson(res, 200, r);
  }

  if (p === '/api/materials' && method === 'GET') {
    if (!requirePerm(req, res, 'material:read')) return;
    return sendJson(res, 200, { items: db.materials });
  }

  m = p.match(/^\/api\/materials\/([^/]+)\/adjust$/);
  if (m && method === 'POST') {
    if (!requirePerm(req, res, 'material:adjust')) return;
    const body = await readBody(req);
    const r = adjustMaterial(decodeURIComponent(m[1]), body);
    if (r.error) return sendJson(res, r.status || 400, r);
    return sendJson(res, 200, r);
  }

  if (p === '/api/defect-codes' && method === 'GET') {
    if (!requirePerm(req, res, 'workorder:read')) return;
    return sendJson(res, 200, { items: db.defectCodes });
  }

  m = p.match(/^\/api\/trace\/([^/]+)$/);
  if (m && method === 'GET') {
    if (!requirePerm(req, res, 'trace:read')) return;
    const t = trace(decodeURIComponent(m[1]));
    if (!t) return sendJson(res, 404, { error: '工单不存在' });
    return sendJson(res, 200, t);
  }

  return sendJson(res, 404, { error: '接口不存在' });
}

function sendMetrics(res) {
  const body = renderMetrics(db);
  res.writeHead(200, {
    'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function createServer() {
  return http.createServer(async (req, res) => {
    const t0 = process.hrtime.bigint();
    const url = new URL(req.url, 'http://localhost');
    const route = routeKey(url.pathname);
    metrics.inFlight += 1;
    let recorded = false;
    const finish = () => {
      if (recorded) return;
      recorded = true;
      metrics.inFlight -= 1;
      const seconds = Number(process.hrtime.bigint() - t0) / 1e9;
      recordRequest(req.method, route, res.statusCode, seconds);
    };
    res.once('finish', finish);
    res.once('close', finish);

    try {
      if (url.pathname === '/metrics') return sendMetrics(res);
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      return serveStatic(req, res, url.pathname);
    } catch (err) {
      sendJson(res, 400, { error: err.message || '请求处理失败' });
    }
  });
}

if (require.main === module) {
  createServer().listen(PORT, () => {
    console.log(`MES 演示系统已启动: http://127.0.0.1:${PORT}`);
    console.log('演示账号: admin/admin123  leader/leader123  operator/op123  quality/qa123');
  });
}

module.exports = {
  createServer, db, overview, trace, createWorkOrder, startWorkOrder, reportWork, inspectWork,
  closeWorkOrder, adjustMaterial, login, can, hashPassword, routeKey, renderMetrics, metrics, business,
};
