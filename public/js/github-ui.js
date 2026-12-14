const feedback = new Map([
  ["signed-in", "已使用 GitHub 登录。"],
  ["linked", "已绑定 GitHub，下次可以直接授权登录。"],
  ["cancelled", "已取消 GitHub 授权。"],
  ["expired", "GitHub 授权已过期，请重新发起。"],
  ["conflict", "该 GitHub 账号已绑定其他账号，或当前账号已有绑定。"],
  ["failed", "GitHub 授权未完成，请稍后重试。"],
  ["unavailable", "站点暂时无法连接 GitHub，请重新发起授权，或使用密码登录。"],
]);

export function readGitHubResult() {
  const url = new URL(location.href);
  const value = url.searchParams.get("github");
  if (value == null) return null;
  url.searchParams.delete("github");
  history.replaceState(null, "", url);
  return feedback.get(value) || null;
}

export async function openGitHub(path, payload, request = fetch) {
  const res = await request(`/api/auth/github/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ route: location.hash.slice(1), ...payload }), signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.url) throw new Error(data?.error || "暂时无法启动 GitHub 授权，请稍后重试。");
  const target = new URL(data.url);
  if (target.origin !== "https://github.com" || target.pathname !== "/login/oauth/authorize") throw new Error("GitHub 授权地址无效。");
  location.assign(target.href);
}
