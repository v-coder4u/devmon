// Security, step 4: keys and tokens in text, which .env files count, and who can read a file. Pure.
// A key found here never leaves this module whole: callers only ever get the masked form.

// [id, name, pattern, where to replace it]. Every pattern starts with a fixed prefix and has bounded parts, so a
// long line is judged in time that grows with its length.
const RULES = [
  ['aws', 'AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, 'https://console.aws.amazon.com/iam/home#/security_credentials'],
  ['github', 'GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36}\b|github_pat_[A-Za-z0-9_]{60,})/g, 'https://github.com/settings/tokens'],
  ['slack', 'Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, 'https://api.slack.com/apps'],
  ['stripe', 'Stripe live key', /\b[sr]k_live_[A-Za-z0-9]{20,}/g, 'https://dashboard.stripe.com/apikeys'],
  ['google', 'Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/g, 'https://console.cloud.google.com/apis/credentials'],
  ['anthropic', 'Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/g, 'https://console.anthropic.com/settings/keys'],
  ['openai', 'OpenAI API key', /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g, 'https://platform.openai.com/api-keys'],
  ['private-key', 'Private key', /-----BEGIN (?:(?:RSA|EC|DSA|OPENSSH|PGP|ENCRYPTED) )?PRIVATE KEY(?: BLOCK)?-----/g, null],
];
// documentation examples, templates and filler ("AKIAIOSFODNN7EXAMPLE", "sk_live_your_key_here", "ghp_xxxx…")
const isPlaceholder = (s) => /example|xxxx|your[_-]|<|>|\.\.\.|changeme|dummy|placeholder|redacted/i.test(s) || /(.)\1{7,}/.test(s);
const mask = (s) => `${s.slice(0, 4)}…${s.slice(-4)}`;

function findSecrets(text) {
  const out = [];
  String(text || '').split('\n').forEach((l, i) => {
    for (const [rule, name, re, rotate] of RULES)
      for (const m of l.matchAll(re)) if (!isPlaceholder(m[0])) out.push({ rule, name, line: i + 1, col: m.index, masked: mask(m[0]), rotate });
  });
  return out.sort((a, b) => a.line - b.line || a.col - b.col).map(({ col, ...x }) => x);
}
const isEnvFile = (name) => /^\.env(\.[\w.-]+)?$/.test(name) && !/\.(example|sample|template|dist|defaults?)$/i.test(name);
// group or others have any access (a key file should be 600, ~/.ssh 700)
const othersCanRead = (mode) => (mode & 0o077) !== 0;

module.exports = { findSecrets, isPlaceholder, mask, isEnvFile, othersCanRead, RULES };
