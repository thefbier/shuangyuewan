// 双月湾行前站 · 投稿/纠错直发接口
// 通道按顺序尝试，任一成功即返回：
//   1) RESEND_API_KEY —— Resend 免费额度 3000 封/月、100 封/天，发到常用邮箱。
//      在 https://resend.com 注册后创建 API Key；RESEND_FROM 可选（默认 onboarding@resend.dev，
//      只能发给注册邮箱；域名验证后可写 form@shuangyuewan.cn）；TO_EMAIL 为收件邮箱。
//   2) SERVERCHAN_SENDKEY —— Server酱，一个 SendKey 直达微信，免费版每天只有 5 条。
//      2026-12-14 已配置为 secret_text；配额满时会失败，前端自动改为提示直接写信。
//   3) ZOHO_API_KEY —— ZeptoMail 备选。
//
// 全部失败或未配置时返回 ok:false + fallback:'email'，前端给出可直接复制的文面，
// 绝不冒充发送成功。密钥只从环境变量读取，绝不写入代码或仓库。

const ZEPTO_ENDPOINT = 'https://api.zeptomail.com/v1.1/email';
const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const MAX_BODY = 1200;

function json(obj, status, extra) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: Object.assign(
      { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      extra || {}
    ),
  });
}

function clean(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max || 200);
}

// 官方规则：SCT 开头 → sctapi.ftqq.com；sctp 开头 → {uid}.push.ft07.com，
// uid 为 sctp 与 t 之间的数字（例：sctp123tXXXX → uid 123）。
function serverchanEndpoint(key) {
  if (/^sctp\d+t/i.test(key)) {
    const uid = /^sctp(\d+)t/i.exec(key)[1];
    return 'https://' + uid + '.push.ft07.com/send/' + key + '.send';
  }
  if (/^sct/i.test(key)) return 'https://sctapi.ftqq.com/' + key + '.send';
  return '';
}

async function sendServerChan(key, title, desp) {
  const endpoint = serverchanEndpoint(key);
  if (!endpoint) throw new Error('bad_sendkey');
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ title: title, desp: desp }).toString(),
  });
  const raw = (await r.text()).slice(0, 500);
  let data = {};
  try { data = JSON.parse(raw); } catch (e) { /* 非 JSON 响应按失败处理 */ }
  if (!r.ok || data.code !== 0) {
    console.error('serverchan_error', r.status, raw);
    return false;
  }
  return true;
}

async function sendResend(key, subject, textbody, env) {
  env = env || {};
  const to = clean(env.TO_EMAIL, 120);
  if (!to) throw new Error('resend_no_to');
  const from = clean(env.RESEND_FROM, 160) || 'onboarding@resend.dev';
  const r = await fetch(RESEND_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: from,
      to: [to],
      subject: subject,
      text: textbody,
    }),
  });
  if (!r.ok) {
    console.error('resend_error', r.status, (await r.text()).slice(0, 300));
    return false;
  }
  return true;
}

async function sendZepto(key, subject, textbody, env) {
  env = env || {};
  const payload = {
    from: {
      address: clean(env.FROM_EMAIL, 120) || 'form@shuangyuewan.cn',
      name: '双月湾行前站 · 投稿',
    },
    to: [{ email_address: { address: clean(env.TO_EMAIL, 120), name: '双月湾行前站' } }],
    subject: subject,
    textbody: textbody,
  };
  const r = await fetch(ZEPTO_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: 'Zoho-enczapikey ' + key,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!r.ok) {
    console.error('zeptomail_error', r.status, (await r.text()).slice(0, 300));
    return false;
  }
  return true;
}

export async function onRequestPost({ request, env }) {
  env = env || {};
  const url = new URL(request.url);
  if (url.pathname !== '/api/tougao') {
    return json({ ok: false, error: 'not_found' }, 404);
  }

  let form;
  try {
    form = await request.formData();
  } catch (e) {
    return json({ ok: false, error: 'bad_form_data' }, 400);
  }

  // 蜜罐：机器人填了隐藏字段就假装成功，不真的发信。
  // 放在配置检查之前：无论通道是否配好，都不给爬虫任何可探测的差异。
  if (form.get('hp_field')) return json({ ok: true });

  const resendKey = clean(env.RESEND_API_KEY, 200);
  const scKey = clean(env.SERVERCHAN_SENDKEY, 200);
  const zohoKey = clean(env.ZOHO_API_KEY, 200);
  if (!resendKey && !scKey && !zohoKey) {
    // 通道未配置：如实告知，前端降级为复制文面/写信，不冒充发送成功。
    return json({ ok: false, error: 'server_misconfigured', fallback: 'email' }, 503);
  }

  const kind = clean(form.get('kind'), 20) || '纠错';
  const page = clean(form.get('page'), 120);
  const body = clean(form.get('body'), MAX_BODY);
  const way = clean(form.get('way'), 20);
  const contact = clean(form.get('contact'), 120);
  const sign = clean(form.get('sign'), 20) || '匿名';
  const name = clean(form.get('name'), 30);

  if (!body) return json({ ok: false, error: 'empty_body' }, 400);
  if (body.length < 20) return json({ ok: false, error: 'body_too_short' }, 400);
  if (way && !contact) return json({ ok: false, error: 'contact_required' }, 400);
  if (sign === '署名' && !name) return json({ ok: false, error: 'name_required' }, 400);

  const stamp = new Date().toISOString();
  const reply = way && contact ? way + ' ' + contact : '不用回';
  const who = sign === '署名' ? (name || '愿意署名，称呼待定') : '匿名';

  // Server酱 title 不能含换行；desp 支持 Markdown。
  const oneLine = (s) => s.replace(/[\r\n]+/g, ' ').slice(0, 80);
  const title = '【双月湾·' + kind + '】' + oneLine(page || '读者投稿');
  const desp = [
    '**类型**：' + kind,
    '',
    '**哪一页**：' + (page || '未指定'),
    '',
    '**正文**：',
    '',
    body,
    '',
    '**回信方式**：' + reply,
    '',
    '**署名**：' + who,
    '',
    '---',
    '来源：https://shuangyuewan.cn/tougao',
    '提交时间：' + stamp,
  ].join('\n');

  const subject = '【双月湾·' + kind + '】' + (page ? page.slice(0, 40) : '读者投稿');
  const textbody = [
    '【双月湾·' + kind + '】' + (page ? '关于：' + page : ''),
    '', body, '',
    '回信方式：' + reply,
    '署名：' + who,
    '', '来源页：https://shuangyuewan.cn/tougao',
    '提交时间：' + stamp,
  ].join('\n');

  const channels = [];
  if (resendKey) channels.push(() => sendResend(resendKey, subject, textbody, env));
  if (scKey) channels.push(() => sendServerChan(scKey, title, desp));
  if (zohoKey) channels.push(() => sendZepto(zohoKey, subject, textbody, env));

  for (const send of channels) {
    try {
      if (await send()) return json({ ok: true });
    } catch (e) {
      console.error('send_failed', e);
    }
  }
  return json({ ok: false, error: 'mail_provider_error', fallback: 'email' }, 502);
}

export async function onRequestOptions() {
  return json({ ok: true }, 204, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
}
