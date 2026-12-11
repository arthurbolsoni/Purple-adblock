// T-859: an Authorization header value with a token after its scheme ("OAuth <token>"); twitch.tv sends "undefined"
// when the page is not logged in. Shared by the worker (player.ts) and the page hook (page/fetch-hook.ts).
const NO_TOKEN = new Set(["", "undefined", "null"]);
export function isLogin(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const [, ...token] = value.trim().split(/\s+/);
  return token.length > 0 && !NO_TOKEN.has(token.join(" ").toLowerCase());
}
