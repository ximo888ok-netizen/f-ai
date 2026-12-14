// A File selected in a browser exposes a name, never an authoritative OS path.
export const fileRulePattern = '^(?:\\*|\\*?[^*<>:"/\\\\|?\\u0000-\\u001f]{1,100})$';

export function checkAgentFile(preferences, name) {
  const file = String(name).split(/[\\/]/u).at(-1).toLowerCase();
  const rule = preferences?.agentFileRules?.find(({ pattern }) => {
    const match = pattern.trim().toLowerCase();
    return match.startsWith('*') ? file.endsWith(match.slice(1)) : file === match;
  });
  if (rule?.access === 'deny') throw new Error('文件安全规则已禁止引用此文件。');
}

export function checkAgentText(preferences, content) {
  if (preferences?.agentSensitiveGuard === false) return;
  if (/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\bBearer\s+[A-Za-z\d._~+\/-]{16,}|\b(?:sk|rk)-[A-Za-z\d_-]{16,}/iu.test(content)) {
    throw new Error('引用资料中检测到私钥或访问令牌。请移除凭据后再试。');
  }
}
