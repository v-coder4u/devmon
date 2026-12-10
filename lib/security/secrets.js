// Security, step 4: keys and tokens in text, which .env files count, and who can read a file. Pure.
// A key found here never leaves this module whole: callers only ever get the masked form.

// [id, name, pattern, where to replace it]. Every pattern starts with a fixed prefix and has bounded parts, so a
// long line is judged in time that grows with its length.
const RULES = [
  ['aws', 'AWS access key', /(?<![A-Z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Z0-9])/g, 'https://console.aws.amazon.com/iam/home#/security_credentials'],
  ['github', 'GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36}\b|github_pat_[A-Za-z0-9_]{60,})/g, 'https://github.com/settings/tokens'],
  ['slack', 'Slack token', /\bxox[abposre]-[A-Za-z0-9-]{10,}/g, 'https://api.slack.com/apps'],
  ['npm', 'npm token', /\bnpm_[A-Za-z0-9]{36}\b/g, 'https://docs.npmjs.com/revoking-access-tokens'],
  ['gitlab', 'GitLab token', /\bglpat-[A-Za-z0-9_-]{20,}/g, 'https://gitlab.com/-/user_settings/personal_access_tokens'],
  ['huggingface', 'Hugging Face token', /\bhf_[A-Za-z]{34}\b/g, 'https://huggingface.co/settings/tokens'],
  ['stripe', 'Stripe live key', /\b[sr]k_live_[A-Za-z0-9]{20,}/g, 'https://dashboard.stripe.com/apikeys'],
  ['google', 'Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/g, 'https://console.cloud.google.com/apis/credentials'],
  ['anthropic', 'Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/g, 'https://console.anthropic.com/settings/keys'],
  // project keys are long and carry - and _; older keys are 48 letters and digits (CSS like sk-toggleable__label is neither)
  ['openai', 'OpenAI API key', /\bsk-(?:proj-|svcacct-|admin-)[A-Za-z0-9_-]{40,}|\bsk-(?!ant-)[A-Za-z0-9]{40,}\b/g, 'https://platform.openai.com/api-keys'],
  ['private-key', 'Private key', /-----BEGIN (?:(?:RSA|EC|DSA|OPENSSH|PGP|ENCRYPTED) )?PRIVATE KEY(?: BLOCK)?-----/g, null],
];
// documentation examples, templates and filler ("AKIAIOSFODNN7EXAMPLE", "sk_live_your_key_here", "ghp_xxxx…")
const isPlaceholder = (s) => /example|xxxx|your[_-]|<|>|\.\.\.|changeme|dummy|placeholder|redacted|0123456|1234567|abcdefg/i.test(s) || /(.)\1{7,}/.test(s);
// A private key header counts only when the key itself follows: the next line that isn't blank or a "Name: value"
// header (encrypted PEMs) is base64. The rest may be on the same line with \n escapes (keys inside JSON or strings).
function keyBodyFollows(lines, i, after) {
  const cap = (x) => x.slice(0, 4096); // a key body is short: never read far, so long lines stay quick
  const rest = [cap(after), ...lines.slice(i + 1, i + 6).map(cap)].join('\n').replace(/(?:\\r)?\\n/g, '\n');
  for (const l of rest.split('\n').map((x) => x.trim().replace(/^["'`]/, ''))) {
    if (!l || /^[A-Za-z-]+: /.test(l)) continue;
    return /^[A-Za-z0-9+/=]{40,}/.test(l);
  }
  return false;
}
const mask = (s) => `${s.slice(0, 4)}…${s.slice(-4)}`;

function findSecrets(text) {
  const out = [], lines = String(text || '').split('\n');
  lines.forEach((l, i) => {
    for (const [rule, name, re, rotate] of RULES) {
      if (rule === 'private-key') { // one per line is enough, and checking each header would be slow on long lines
        const m = re.exec(l); re.lastIndex = 0;
        if (m && keyBodyFollows(lines, i, l.slice(m.index + m[0].length))) out.push({ rule, name, line: i + 1, col: m.index, masked: mask(m[0]), rotate });
        continue;
      }
      for (const m of l.matchAll(re))
        if (!isPlaceholder(m[0])) out.push({ rule, name, line: i + 1, col: m.index, masked: mask(m[0]), rotate });
    }
  });
  return out.sort((a, b) => a.line - b.line || a.col - b.col).map(({ col, ...x }) => x);
}
const isEnvFile = (name) => /^\.env(\.[\w.-]+)?$/.test(name) && !/\.(example|sample|template|dist|defaults?)$/i.test(name);
// group or others have any access (a key file should be 600, ~/.ssh 700)
const othersCanRead = (mode) => (mode & 0o077) !== 0;

module.exports = { findSecrets, isPlaceholder, mask, isEnvFile, othersCanRead, RULES };
