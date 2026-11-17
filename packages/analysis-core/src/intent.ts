import type { Operation } from "./models.js";

export const operationLabels: Record<Operation, string> = {
  create: "新增", delete: "删除", update: "修改", read: "查询",
  import: "导入", export: "导出", upload: "上传", download: "下载", auth: "身份认证", action: "业务动作",
};

export function inferOperation(value: string): Operation | undefined {
  const words = value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_/-]/g, " ");
  if (/^\s*(?:查询|筛选|搜索|获取|加载|分页|\b(query|search|filter|fetch|load|list|get)\b)/i.test(words)) return "read";
  if (/导入|\bimport\b/i.test(words)) return "import";
  if (/导出|\bexport\b/i.test(words)) return "export";
  if (/上传|\bupload\b/i.test(words)) return "upload";
  if (/下载|\bdownload\b/i.test(words)) return "download";
  if (/登录|登出|注销登录|刷新令牌|身份认证|发送验证码|\b(login|logout|authenticate)\b|\bsign (in|out)\b|\brefresh token\b/i.test(words)) return "auth";
  if (/删除|移除|删掉|\b(delete|remove)\b/i.test(words)) return "delete";
  if (/修改|编辑|更新|\b(update|edit|patch|modify)\b/i.test(words)) return "update";
  if (/新增|新建|创建|添加|\b(create|add|insert)\b/i.test(words)) return "create";
  if (/查询|筛选|搜索|获取|加载|分页|\b(query|search|filter|fetch|load|list|get|pagination)\b/i.test(words)) return "read";
  if (/审批|审核|通过|驳回|撤回|启用|停用|禁用|发布|下架|取消|支付|退款|计算|重试|同步|发送|触发|启动|终止|签到|抽奖|预约|\b(approve|reject|withdraw|enable|disable|publish|unpublish|cancel|pay|refund|calculate|retry|sync|send|trigger|start|stop|reserve)\b/i.test(words)) return "action";
  return undefined;
}
