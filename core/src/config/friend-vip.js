/**
 * 好友申请 / 好友号池 VIP 门禁总开关。
 *
 * 当前状态：关闭（VIP 功能禁用，所有登录用户都能使用好友申请与好友号池）。
 *
 * - false（默认，当前）：
 *   - 后端 requireFriendVip 直接放行，不再校验 VIP / 管理员角色；
 *   - /api/user/me 返回 friendVipEnabled:false；
 *   - 前端好友申请页跳过 VIP 检查，直接显示功能入口。
 * - true（恢复 VIP）：把下面的 VIP_DEFAULT_ENABLED 改成 true，
 *   或设置环境变量 FRIEND_VIP_ENABLED=true，然后重启服务即可。
 *
 * 所有 VIP 相关代码（卡密 VIP 字段、session.vip、用户管理 VIP 勾选框、
 * requireFriendVip 的校验逻辑、前端 VIP 提示块）全部保留，不删除，随时可恢复。
 */
const VIP_DEFAULT_ENABLED = false;

const FRIEND_VIP_ENABLED = process.env.FRIEND_VIP_ENABLED !== undefined
  ? String(process.env.FRIEND_VIP_ENABLED).trim().toLowerCase() === 'true'
  : VIP_DEFAULT_ENABLED;

module.exports = { FRIEND_VIP_ENABLED };
