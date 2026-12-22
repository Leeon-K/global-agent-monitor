import { assert, test } from 'orca/testing'
import { clean, context, estimate, parseEstimate, readStream, relayConfig } from './summary'

test('only bounded, redacted user and assistant text reaches the estimator', () => {
  const raw = [
    '安全信息', 'Authorization: Bearer private1', 'export MY_API_KEY="private2"',
    '{"ANTHROPIC_AUTH_TOKEN": "private3"}', 'https://user:private4@example.com',
    'secret = private5', '-----BEGIN RSA PRIVATE KEY-----', 'private6', '-----END RSA PRIVATE KEY-----',
    'token: private7', 'cookie: private8', 'api-key private9', '密钥为private10'
  ].join('\n')
  const result = context(raw, null, [
    { kind: 'tool', text: 'private11' }, { kind: 'message', role: 'system', text: 'private12' },
    { kind: 'message', role: 'assistant', text: 'private13' },
    { kind: 'message', role: 'user', text: raw },
    { kind: 'message', role: 'assistant', text: '测试正常'.repeat(1200) + '等确认' }
  ])
  assert.ok(!JSON.stringify(result).includes('private'))
  assert.ok(result.goal.startsWith('安全信息'))
  assert.ok(result.recent.length <= 3200 && result.recent.endsWith('等确认'))
  assert.equal(clean('sk-' + 'fake'.repeat(15), 36), '[已隐藏]')
  assert.equal(context('问题', '预览', [{ kind: 'tool' }]).recent, '预览')
})

test('SSE chunks split across UTF-8 characters and events produce a bounded, strict estimate', async () => {
  const part = (content: string) => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\r\n\r\n'
  const bytes = new TextEncoder().encode(': ok\n' + part('{"percent":100,"stage":"联调中",') +
    part('"summary":"等待验证"}') + 'data: [DONE]\n')
  const result = await readStream(new ReadableStream({ start(c) {
    for (let i = 0; i < bytes.length; i += 2) c.enqueue(bytes.slice(i, i + 2))
    c.close()
  } }))
  assert.deepEqual(result, { percent: 95, stage: '联调中', summary: '等待验证' })
  const low = parseEstimate(JSON.stringify({ percent: 0, stage: '验证'.repeat(5), summary: '回归'.repeat(60) }))
  assert.equal(low.percent, 5)
  assert.equal(low.stage.length, 6)
  assert.equal(low.summary.length, 36)
  for (const bad of ['{}', 'not JSON', '{"percent":"80","stage":"a","summary":"b"}',
    '{"percent":55,"summary":"任务已完成","stage":"a"}', '{"percent":55,"stage":"a","summary":"b","extra":1}']) {
    assert.throws(() => parseEstimate(bad))
  }
})

test('relay uses SSE, aborts on deadline and does not accept HTTP failure', async () => {
  const input = context('目标', '预览', [])
  const signal = new AbortController().signal
  let sent = false
  const stalled: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    sent = body.model === 'gemini-4-neon' && body.stream && init?.redirect === 'error'
    return new Promise((_ok, reject) => init!.signal!.addEventListener('abort', () => reject(Error('deadline'))))
  }
  await assert.rejects(estimate(input, signal, stalled, () => 'test-only', 10), /deadline/)
  assert.ok(sent)
  await assert.rejects(estimate(input, signal, async () => new Response(null, { status: 503 }), () => 'test-only'))
})

test('mask credential values, including shell arguments, without dropping technical prose', () => {
  const normal = '修复 auth 登录态，优化 token 计数，讨论 cookie 生命周期和 password 输入框'
  assert.equal(clean(normal, 120), normal)
  assert.equal(clean('fix-auth-cookie-expiration-123456789', 100), 'fix-auth-cookie-expiration-123456789')
  const examples = ['curl -u dev:maskedValue', 'curl --user="dev:maskedValue"', 'redis-cli -a maskedValue',
    'mysql -pmaskedValue', 'sshpass -p maskedValue', 'Basic maskedValue', 'Bearer maskedValue',
    'PHPSESSID=maskedValue', 'JSESSIONID=maskedValue', 'sid=maskedValue', 'DB_PWD=maskedValue', 'REDIS_PASS=maskedValue',
    'MYSQL_PWD=maskedValue', 'https://host/?pwd=maskedValue&pass=maskedValue&jwt=maskedValue',
    'token:\n\nmaskedValue', 'cookie:\n\nmaskedValue', 'Cookie: sid=abc; extra=maskedValue',
    'auth: maskedValue', 'credential=maskedValue', 'prefix_ASIAmaskedValue123456', 'prefix_AKIAmaskedValue123456',
    'sk_live_maskedValue', 'sk_test_maskedValue', 'npm_maskedValue', 'nvapi-maskedValue']
  for (const [i, example] of examples.entries()) {
    const title = clean('前文 ' + example + ' 保留后文', 120)
    assert.ok(!title.includes('maskedValue') && title.includes('保留后文'), 'case ' + i)
    assert.ok(!context(example, null, []).goal.includes('maskedValue'), 'context case ' + i)
  }
})

test('strict relay host, trimmed credential, missing home and malformed files', async () => {
  const config = (url: string, auth: string) => () => Promise.resolve(JSON.stringify({
    env: { ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: auth }
  }))
  const good = 'https://api.ai-infer.com/v1/'
  assert.equal(await relayConfig('/example/test', config(' ' + good + '\n', ' sample\n')), 'sample')
  for (const bad of ['http://api.ai-infer.com', good + 'redirect', 'https://api.ai-infer.com.evil', 'https://api.ai-infer.comv1']) {
    await assert.rejects(relayConfig('/example/test', config(bad, 'sample')))
  }
  for (const bad of [' ', 'line\nbreak', 'a b']) await assert.rejects(relayConfig('/example/test', config(good, bad)))
  await assert.rejects(relayConfig('', config(good, 'sample')))
  await assert.rejects(relayConfig('/example/test', async () => { throw Error('missing') }), /relay unavailable/)
  await assert.rejects(relayConfig('/example/test', async () => 'bad'), /relay unavailable/)
})

test('single JSON in prose or fences accepts intermediate milestones but not global completion', () => {
  const json = JSON.stringify({ percent: 70, stage: 'auth', summary: '单元测试全部完成，下一步联调 token 计数' })
  assert.equal(parseEstimate('说明\n```json\n' + json + '\n```').stage, 'auth')
  assert.ok(parseEstimate('结果 ' + json + ' 。').summary.includes('token'))
  assert.throws(() => parseEstimate(json + json))
  assert.throws(() => parseEstimate(json.replace('单元测试全部完成，下一步联调 token 计数', '全部完成')))
})

test('short follow-ups preserve prior progress and respect Unicode codepoint boundaries', () => {
  const c = context('继续', null, [
    { kind: 'message', role: 'assistant', text: '已完成基线测试' },
    { kind: 'message', role: 'user', text: '继续' },
    { kind: 'message', role: 'assistant', text: '🚀'.repeat(4000) }
  ])
  assert.ok(c.recent.includes('已完成基线测试') && c.recent.includes('继续'))
  assert.ok(!/[\uD800-\uDFFF]/u.test(c.recent))
})

test('SSE rejects errors, oversized streams and echoed credentials; abort cancels the reader', async () => {
  const sse = (s: string) => new Response(s).body!
  for (const body of ['data: {"error":"bad"}', 'data: invalid', 'x'.repeat(256001)]) await assert.rejects(readStream(sse(body)))
  const delta = 'data: ' + JSON.stringify({ choices: [{ delta: { content:
    JSON.stringify({ percent: 20, stage: '联调', summary: '待确认' }) } }] })
  assert.equal((await readStream(sse(delta))).percent, 20)
  await assert.rejects(readStream(sse(delta), undefined, '待确认'), /sensitive response/)
  let cancelled = false
  const pending = () => new ReadableStream<Uint8Array>({ cancel() { cancelled = true } })
  const controller = new AbortController()
  const p = readStream(pending(), controller.signal)
  controller.abort()
  await assert.rejects(p)
  assert.ok(cancelled)
  cancelled = false
  await assert.rejects(estimate(context('目标', '', []), new AbortController().signal,
    async () => new Response(pending(), { status: 401 }), () => 'test'))
  assert.ok(cancelled)
})
