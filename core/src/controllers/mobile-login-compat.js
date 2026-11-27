"use strict";

/**
 * App（farm-mobile）扫码登录任务接口适配。
 *
 * App 使用两套与网页面板不同的任务协议：字段是 snake_case（task_id / qr_image /
 * qr_url / expires_at），并且把二维码当图片地址拉取。本模块在原能力之上薄封装：
 * - QQ：复用 services/napcat-login（NapCat 扫码插件），状态机 waiting_scan/scanned/confirmed
 * - 微信：复用 services/wx-login-adapter（应用宝协议），状态机 waiting/scanned/authorized/ready_for_code
 *
 * 不改动网页面板已有的 /api/napcat-login、/api/qr-login 路由。
 */

const crypto = require("node:crypto");
const napcatLogin = require("../services/napcat-login");
const wxAdapter = require("../services/wx-login-adapter");

const WX_APP_ID = "wx5306c5978fdb76e4";
const WX_TASK_TTL_MS = 110 * 1000;
const WX_TASK_LIMIT = 32;

// taskId -> { id, owner, sessionId, qr, status, createdAt, expiresAt, openid, nickname }
const wxTasks = new Map();

function currentOwner(req) {
  return String((req && req.currentUser && req.currentUser.username) || "");
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function failure(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function statusForQqError(error) {
  const text = errorMessage(error);
  if (/未配置|配置不完整|没有读到/.test(text)) return 503;
  if (/不存在|已过期/.test(text)) return 404;
  if (/无权/.test(text)) return 403;
  if (/请先完成|正在进行|请稍后/.test(text)) return 409;
  return 502;
}

function sweepWxTasks() {
  const now = Date.now();
  for (const [id, task] of wxTasks) {
    if (task.expiresAt <= now) wxTasks.delete(id);
  }
  while (wxTasks.size > WX_TASK_LIMIT) {
    const oldest = wxTasks.keys().next();
    if (oldest.done) break;
    wxTasks.delete(oldest.value);
  }
}

function ownedWxTask(req, id) {
  const task = wxTasks.get(String(id || ""));
  if (!task) throw failure("登录任务不存在或已过期", 404);
  if (task.owner !== currentOwner(req)) throw failure("无权访问此登录任务", 403);
  return task;
}

function assertWxTaskLive(task) {
  if (task.expiresAt <= Date.now() || wxTasks.get(task.id) !== task) {
    wxTasks.delete(task.id);
    throw failure("登录任务已过期，请重新扫码", 410);
  }
}

function qrUrl(taskId) {
  return `/api/wx-login/tasks/${taskId}/qr`;
}

function wxTaskDto(task) {
  return {
    task_id: task.id,
    app_id: WX_APP_ID,
    status: task.status,
    qr_url: qrUrl(task.id),
    expires_at: Math.floor(task.expiresAt / 1000),
  };
}

// QQ 任务状态：cleaning 说明已取到 code、正在清理登录态，对 App 仍是「已确认」;
// cleanup_failed 对 App 是终态失败。
const QQ_STATUS = Object.freeze({
  waiting_scan: "waiting_scan",
  scanned: "scanned",
  confirmed: "confirmed",
  cleaning: "confirmed",
  cleanup_failed: "failed",
  expired: "expired",
});

function qqTaskDto(task) {
  const status = QQ_STATUS[String(task && task.status)] || String((task && task.status) || "waiting_scan");
  return {
    task_id: String((task && task.taskId) || ""),
    status,
    qr_image: String((task && task.qrImage) || ""),
    expires_at: Math.floor(Number((task && task.expiresAt) || 0) / 1000),
  };
}

function imageType(buffer) {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (buffer.length >= 6 && buffer.subarray(0, 3).toString("latin1") === "GIF") return "image/gif";
  return "image/png";
}

/**
 * App 保存账号时会带上 wxLoginTaskId，但不带 wxSessionId/wxid。
 * 账号路由据此把扫码会话里的 loginBuffer 等凭证补到新账号，行为与网页面板一致。
 */
function pendingWxBinding(taskId, owner) {
  const task = wxTasks.get(String(taskId || ""));
  if (!task) return null;
  if (task.owner !== String(owner || "")) return null;
  if (task.expiresAt <= Date.now()) return null;
  if (!task.openid || !task.sessionId) return null;
  return { sessionId: task.sessionId, openid: task.openid };
}

function registerMobileLoginCompatRoutes({ app, requireAdminToken }) {
  if (!app) throw new Error("registerMobileLoginCompatRoutes 需要 app");
  if (typeof requireAdminToken !== "function") throw new Error("扫码登录路由必须配置鉴权");
  const auth = requireAdminToken;

  // ==================== App：QQ 扫码登录 ====================

  app.post("/api/qq-login/tasks", auth, async (req, res) => {
    const owner = currentOwner(req);
    if (!owner) return res.status(401).json({ ok: false, error: "登录状态已失效，请重新登录" });
    try {
      const task = await napcatLogin.create(owner, { refresh: req.body?.refresh === true });
      return res.json({ ok: true, data: qqTaskDto(task) });
    } catch (error) {
      return res.status(statusForQqError(error)).json({ ok: false, error: errorMessage(error) });
    }
  });

  app.post("/api/qq-login/tasks/:taskId/status", auth, async (req, res) => {
    const owner = currentOwner(req);
    try {
      const task = await napcatLogin.status(String(req.params.taskId || ""), owner);
      return res.json({ ok: true, data: qqTaskDto(task) });
    } catch (error) {
      return res.status(statusForQqError(error)).json({ ok: false, error: errorMessage(error) });
    }
  });

  app.post("/api/qq-login/tasks/:taskId/code", auth, async (req, res) => {
    const owner = currentOwner(req);
    try {
      const result = await napcatLogin.code(String(req.params.taskId || ""), owner);
      const code = String((result && result.code) || "");
      if (!code) return res.status(502).json({ ok: false, error: "扫码插件未返回登录 code" });
      return res.json({
        ok: true,
        data: {
          code,
          nickname: String((result && result.nickname) || ""),
          uin: String((result && result.uin) || ""),
          app_id: napcatLogin.APP_ID,
        },
      });
    } catch (error) {
      return res.status(statusForQqError(error)).json({ ok: false, error: errorMessage(error) });
    }
  });

  app.post("/api/qq-login/tasks/:taskId/cancel", auth, async (req, res) => {
    const owner = currentOwner(req);
    try {
      await napcatLogin.cancel(String(req.params.taskId || ""), owner);
      return res.json({ ok: true, data: { task_id: String(req.params.taskId || ""), status: "cancelled" } });
    } catch (error) {
      return res.status(statusForQqError(error)).json({ ok: false, error: errorMessage(error) });
    }
  });

  // ==================== App：微信扫码登录 ====================

  app.post("/api/wx-login/tasks", auth, async (req, res) => {
    const owner = currentOwner(req);
    if (!owner) return res.status(401).json({ ok: false, error: "登录状态已失效，请重新登录" });
    const appId = String(req.body?.app_id || WX_APP_ID).trim() || WX_APP_ID;
    if (appId !== WX_APP_ID) {
      return res.status(400).json({ ok: false, error: `不支持的微信 app_id：${appId}` });
    }
    try {
      sweepWxTasks();
      const result = await wxAdapter.getQRCode(owner);
      if (!result || result.Success !== true) {
        return res.status(502).json({ ok: false, error: String((result && result.Message) || "获取微信二维码失败") });
      }
      const id = crypto.randomBytes(16).toString("hex");
      const createdAt = Date.now();
      const task = {
        id,
        owner,
        sessionId: String((result.Data && result.Data.Uuid) || ""),
        qr: Buffer.from(String((result.Data && result.Data.QrBase64) || ""), "base64"),
        status: "waiting",
        createdAt,
        expiresAt: createdAt + WX_TASK_TTL_MS,
        openid: "",
        nickname: "",
      };
      if (!task.sessionId || task.qr.length === 0) {
        return res.status(502).json({ ok: false, error: "微信服务未返回有效二维码" });
      }
      sweepWxTasks();
      if (wxTasks.size >= WX_TASK_LIMIT) {
        return res.status(429).json({ ok: false, error: "扫码任务过多，请稍后重试" });
      }
      wxTasks.set(id, task);
      return res.json({ ok: true, data: wxTaskDto(task) });
    } catch (error) {
      return res.status(502).json({ ok: false, error: `获取微信二维码失败: ${errorMessage(error)}` });
    }
  });

  // App 图片加载器携带登录凭证，二维码同样校验任务归属。
  app.get("/api/wx-login/tasks/:taskId/qr", auth, (req, res) => {
    const task = wxTasks.get(String(req.params.taskId || ""));
    if (task && task.owner !== currentOwner(req)) {
      return res.status(403).json({ ok: false, error: "无权访问此登录任务" });
    }
    if (!task || !task.qr || task.qr.length === 0) {
      return res.status(404).json({ ok: false, error: "二维码不存在或已过期" });
    }
    if (task.expiresAt <= Date.now()) {
      wxTasks.delete(task.id);
      return res.status(410).json({ ok: false, error: "二维码已过期，请重新获取" });
    }
    res.setHeader("Cache-Control", "no-store");
    return res.type(imageType(task.qr)).send(task.qr);
  });

  app.get("/api/wx-login/tasks/:taskId/status", auth, async (req, res) => {
    const owner = currentOwner(req);
    let task;
    try {
      task = ownedWxTask(req, req.params.taskId);
      assertWxTaskLive(task);
    } catch (error) {
      return res.status(error.status || 404).json({ ok: false, error: errorMessage(error) });
    }
    if (task.expiresAt <= Date.now()) {
      wxTasks.delete(task.id);
      return res.json({ ok: true, data: { ...wxTaskDto(task), status: "expired" } });
    }
    if (["ready_for_code", "cancelled", "failed"].includes(task.status)) {
      return res.json({ ok: true, data: wxTaskDto(task) });
    }
    try {
      const result = await wxAdapter.checkQR(task.sessionId, owner);
      assertWxTaskLive(task);
      if (!result || result.Success !== true) {
        const text = String((result && result.Message) || "微信扫码状态未知");
        task.status = /过期/.test(text) ? "expired" : (/取消/.test(text) ? "cancelled" : "failed");
        if (task.status !== "cancelled") wxTasks.delete(task.id);
        return res.json({ ok: true, data: { ...wxTaskDto(task), status: task.status, message: text } });
      }
      const data = (result && result.Data) || {};
      if (data.acctSectResp) {
        task.status = "authorized";
        task.openid = String(data.acctSectResp.userName || "");
        task.nickname = String(data.acctSectResp.nickName || "");
      } else if (Number(data.status) === 1) {
        task.status = "scanned";
      } else {
        task.status = "waiting";
      }
      return res.json({ ok: true, data: wxTaskDto(task) });
    } catch (error) {
      task.status = "failed";
      return res.json({ ok: true, data: { ...wxTaskDto(task), status: task.status, message: `检查登录状态失败: ${errorMessage(error)}` } });
    }
  });

  app.post("/api/wx-login/tasks/:taskId/confirm", auth, (req, res) => {
    let task;
    try {
      task = ownedWxTask(req, req.params.taskId);
      assertWxTaskLive(task);
    } catch (error) {
      return res.status(error.status || 404).json({ ok: false, error: errorMessage(error) });
    }
    if (task.status === "ready_for_code") {
      return res.json({ ok: true, data: { task_id: task.id, status: task.status } });
    }
    if (task.status !== "authorized") {
      return res.status(409).json({ ok: false, error: "微信扫码尚未重新授权，请等待授权完成后再继续" });
    }
    task.status = "ready_for_code";
    return res.json({ ok: true, data: { task_id: task.id, status: task.status } });
  });

  app.post("/api/wx-login/tasks/:taskId/code", auth, async (req, res) => {
    const owner = currentOwner(req);
    let task;
    try {
      task = ownedWxTask(req, req.params.taskId);
      assertWxTaskLive(task);
    } catch (error) {
      return res.status(error.status || 404).json({ ok: false, error: errorMessage(error) });
    }
    if (task.status !== "ready_for_code" || !task.openid) {
      return res.status(409).json({ ok: false, error: "请先完成微信扫码授权并确认" });
    }
    try {
      if (!task.codePromise) {
        task.codePromise = wxAdapter.getFarmCode(task.openid, { sessionId: task.sessionId, owner });
      }
      const result = await task.codePromise;
      assertWxTaskLive(task);
      if (!result || result.Success !== true) {
        return res.status(502).json({ ok: false, error: String((result && result.Message) || "获取微信 Code 失败") });
      }
      const code = String((result.Data && result.Data.code) || "");
      if (!code) return res.status(502).json({ ok: false, error: "微信服务未返回登录 code" });
      // 不删除任务：App 随后带 wxLoginTaskId 保存账号，仍需借此把扫码凭证写入账号。
      return res.json({
        ok: true,
        data: {
          openid: task.openid,
          app_id: WX_APP_ID,
          code,
          nickname: task.nickname || "微信用户",
          err_msg: "login:ok",
        },
      });
    } catch (error) {
      return res.status(502).json({ ok: false, error: `获取微信 Code 失败: ${errorMessage(error)}` });
    }
  });

  app.delete("/api/wx-login/tasks/:taskId", auth, (req, res) => {
    const task = wxTasks.get(String(req.params.taskId || ""));
    if (task && task.owner === currentOwner(req)) wxTasks.delete(task.id);
    return res.json({ ok: true, data: { task_id: String(req.params.taskId || ""), status: "cancelled" } });
  });

  // ==================== App：登录页签能力 ====================

  app.get("/api/settings/login-config", auth, (_req, res) => {
    let capability = {};
    try {
      capability = napcatLogin.capability() || {};
    } catch (_error) {
      capability = {};
    }
    const qqQrLogin = Boolean(capability.launchEnabled === true || napcatLogin.launchEnabled?.() === true);
    return res.json({
      ok: true,
      data: {
        wechatQrLogin: true,
        qqQrLogin,
        qqQrLoginReady: capability.enabled === true,
        qqQrLoginReasons: Array.isArray(capability.reasons) ? capability.reasons.map(String) : [],
      },
    });
  });
}

module.exports = { registerMobileLoginCompatRoutes, pendingWxBinding };