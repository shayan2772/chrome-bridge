// Hides secrets in what the network tools show the agent: URLs, headers and bodies. Values are replaced, names and
// structure stay, so the agent can still see that a token was sent without seeing the token.
const HIDDEN = 'REDACTED';

const SECRET_PARAM = /(token|key|auth|secret|pass|sig|session|code|jwt|credential|bearer)/i;
export function redactUrl(url) {
  try {
    const u = new URL(url);
    if (u.username || u.password) { u.username = HIDDEN; u.password = ''; }
    for (const k of [...u.searchParams.keys()]) if (SECRET_PARAM.test(k)) u.searchParams.set(k, HIDDEN);
    if (/[#&](access_token|id_token|token|code)=/i.test(u.hash)) u.hash = HIDDEN;
    return u.toString();
  } catch { return url; }
}

const SECRET_HEADER = /cookie|token|auth|secret|passw|key|session|signature|credential|jwt|csrf|xsrf/i;
// These look secret by name but only describe the request, and a 401 or CORS error can't be explained without them.
const OPEN_HEADER = /^(:authority|www-authenticate|access-control-.*|sec-fetch-.*|content-.*)$/i;
export function redactHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (SECRET_HEADER.test(k) && !OPEN_HEADER.test(k)) {
      const scheme = /authorization/i.test(k) && /^(\w+) \S/.exec(v);
      out[k] = scheme ? `${scheme[1]} ${HIDDEN}` : HIDDEN;
    } else out[k] = /^(referer|location|origin)$/i.test(k) ? redactUrl(v) : redactText(String(v));
  }
  return out;
}

// Field names in a body. Narrower than the URL list: an error's "code", "key" or "session_count" must stay readable.
const SECRET_FIELD = /passw|passphrase|secret|token|authorization|api[-_]?key|access[-_]?key|private[-_]?key|credential|jwt|cookie|session[-_]?(id|key)|card[-_]?(number|no)|^(pwd|pass|otp|totp|pin|cvv|cvc|ssn|iban|pan|auth|bearer|mfa[-_]?code|verification[-_]?code)$/i;
const OPEN_FIELD = /tokens$|token[-_]?(count|type|limit|usage)|expires/i; // "max_tokens", "token_type"
export const isSecretField = (k) => SECRET_FIELD.test(k) && !OPEN_FIELD.test(k);

// Secrets recognised by their own shape, wherever they are.
function redactText(s) {
  return s
    .replace(/\beyJ[\w-]{8,}\.[\w-]+\.[\w-]*/g, HIDDEN) // JWT
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/g, `$1 ${HIDDEN}`)
    .replace(/\b(sk|pk|rk|ghp|gho|ghs|xox[abprs]|AKIA|AIza)[-_]?[\w-]{16,}/g, HIDDEN);
}

function redactJson(v, depth = 0) {
  if (typeof v === 'string') return redactText(v);
  if (!v || typeof v !== 'object' || depth > 40) return v;
  if (Array.isArray(v)) return v.map((x) => redactJson(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => {
    if (!isSecretField(k) || x === null || typeof x === 'boolean' || x === '') return [k, redactJson(x, depth + 1)];
    return [k, typeof x === 'object' ? redactObject(x) : HIDDEN];
  }));
}
// Everything inside a field with a secret name ({"credentials": {"user": ..., "value": ...}}), keeping its shape.
function redactObject(v) {
  if (Array.isArray(v)) return v.map(redactObject);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactObject(x)]));
  return v === null || typeof v === 'boolean' ? v : HIDDEN;
}

export function redactBody(text, mime = '') {
  const s = String(text ?? '');
  if (/^\s*[[{]/.test(s)) {
    try { return JSON.stringify(redactJson(JSON.parse(s)), null, 1); } catch { /* not whole JSON: the patterns below */ }
  }
  if (/x-www-form-urlencoded/i.test(mime) || (/^[^\s=&<{]+=[^\s]*$/.test(s) && !mime)) {
    return s.split('&').map((p) => {
      const i = p.indexOf('=');
      let k = i < 0 ? p : p.slice(0, i);
      try { k = decodeURIComponent(k.replace(/\+/g, ' ')); } catch {}
      return i >= 0 && isSecretField(k) ? `${p.slice(0, i)}=${HIDDEN}` : redactText(p);
    }).join('&');
  }
  return redactText(s)
    .replace(/(name="([^"]+)"[^\r\n]*(?:\r?\n[^\r\n]+)*\r?\n\r?\n)([^\r\n]*)/g, (m, head, k) => (isSecretField(k) ? head + HIDDEN : m)) // multipart
    .replace(/("([^"\\\n]{1,60})"\s*:\s*)("(?:[^"\\]|\\.)*"?|-?\d[\d.]*)/g, (m, head, k) => (isSecretField(k) ? `${head}"${HIDDEN}"` : m)); // JSON lines, cut JSON
}
