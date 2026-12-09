import type { IncomingMessage, ServerResponse } from 'node:http';

export const feishuDocumentPath = '/preview';
export const feishuDocumentLocalHost = (port: number) => 'feishu-preview.localhost:' + port;

const sdkOrigin = 'https://sf1-scmcdn-cn.feishucdn.com';
const sdkUrl = sdkOrigin + '/obj/feishu-static/docComponentSdk/lib/1.0.13.js';
const sdkIntegrity = 'sha384-ByI+3Jm35DTJyYP7o91f9XfO5Fbo93VtYoHHT5FJBP1E7HiysgWxaZnXsD4A1N++';
const webSdkOrigin = 'https://lf3-cdn-tos.bytegoofy.com';
const webSdkUrl = webSdkOrigin + '/obj/goofy/locl/lark/external_js_sdk/h5-js-sdk-1.2.21.js';
const webSdkIntegrity = 'sha384-OI+hXwk4HM6UA2vZDyRRxWflubh6XnMSA3TPaVBZ612YK+CiReVmvWOwidanl6X7';

export function serveFeishuDocumentFrame(request: IncomingMessage, response: ServerResponse, parents: string[], ancestors: string[]) {
  const kind = request.url === feishuDocumentPath + '?component=selector' ? 'selector'
    : request.url === feishuDocumentPath + '?component=profile' ? 'profile' : undefined;
  if (request.method !== 'GET' || !kind && request.url !== feishuDocumentPath) {
    response.writeHead(404).end(); return;
  }
  // Feishu's SDK needs a real origin. This host serves only the component frames, never Yard APIs or assets.
  const assets = kind ? webSdkOrigin + ' ' + sdkOrigin : sdkOrigin;
  response.setHeader('Content-Security-Policy', [
    "default-src 'none'", "sandbox allow-scripts allow-same-origin", "base-uri 'none'", "form-action 'none'",
    "script-src 'unsafe-inline' " + assets, "style-src 'unsafe-inline'" + (kind ? ' ' + assets : ''),
    'connect-src https://open.feishu.cn https://internal-api-space.feishu.cn' + (kind ? ' https://internal-api-lark-api.feishu.cn' : ''),
    ...(kind ? ['img-src data: https://*.feishu.cn https://*.feishucdn.com https://*.larksuitecdn.com ' + webSdkOrigin,
      'font-src ' + assets] : []),
    'frame-src https://feishu.cn https://*.feishu.cn', 'frame-ancestors ' + [...parents, ...ancestors].join(' '),
  ].join('; '));
  response.setHeader('Referrer-Policy', 'strict-origin');
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (kind) { response.end(webComponentHtml(kind, parents)); return; }
  response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Feishu document preview</title><style>html,body,#document{height:100%;margin:0}body{overflow:hidden}</style>
<div id="document"></div><script>
(() => {
  const hosts = ${JSON.stringify(parents)};
  let component;
  const loadSdk = () => new Promise((resolve, reject) => {
    if (window.DocComponentSdk) { resolve(); return; }
    const script = document.createElement('script');
    script.src = ${JSON.stringify(sdkUrl)};
    script.integrity = ${JSON.stringify(sdkIntegrity)};
    script.crossOrigin = 'anonymous';
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
  async function mount(event) {
    if (parent === window || event.source !== parent || !hosts.includes(event.origin) ||
      event.data?.type !== 'yard-feishu-document' || event.data.preview?.auth?.url !== location.origin + location.pathname) return;
    removeEventListener('message', mount);
    const send = state => parent.postMessage({ type: 'yard-feishu-document-state', state }, event.origin);
    try {
      await loadSdk();
      const { auth, src } = event.data.preview;
      component = new window.DocComponentSdk({
        auth, src, mount: document.getElementById('document'),
        theme: event.data.dark === true ? 'dark' : 'light',
        size: { width: '100%', height: '100%' },
        config: { extensions: {
          content: { readonly: true }, suiteNavBar: { disable: true },
          comment: { partial: { disable: true }, global: { disable: true } }, like: { disable: true },
        } },
        onMountSuccess: () => send('ready'), onMountTimeout: () => send('error'),
        onAuthError: () => send('auth-error'), onError: () => send('error'),
      });
      await component.start();
    } catch { send('error'); }
  }
  addEventListener('message', mount);
  addEventListener('pagehide', () => component?.destroy(), { once: true });
})();
</script></html>`);
}

function webComponentHtml(kind: 'selector' | 'profile', parents: string[]) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Feishu ${kind === 'selector' ? 'document search' : 'member card'}</title>
<style>html,body{margin:0}body{padding:3px;color-scheme:light dark}#component{min-width:0}</style>
<div id="component"></div><script>
(() => {
  const hosts = ${JSON.stringify(parents)}, kind = ${JSON.stringify(kind)};
  const api = kind === 'selector' ? 'selector' : 'user_profile';
  const root = document.getElementById('component');
  let component;
  const loadSdk = () => new Promise((resolve, reject) => {
    if (window.webComponent) { resolve(); return; }
    const script = document.createElement('script');
    script.src = ${JSON.stringify(webSdkUrl)};
    script.integrity = ${JSON.stringify(webSdkIntegrity)};
    script.crossOrigin = 'anonymous';
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
  function release() { component?.unmount?.(); }
  async function mount(event) {
    const { auth, member } = event.data?.component ?? {};
    if (parent === window || event.source !== parent || !hosts.includes(event.origin) ||
      event.data?.type !== 'yard-feishu-web-component' || event.data.kind !== kind ||
      auth?.url !== location.origin + location.pathname || auth.jsApiList?.length !== 1 || auth.jsApiList[0] !== api) return;
    removeEventListener('message', mount);
    const send = (detail) => parent.postMessage({ type: 'yard-feishu-web-component-state', kind, ...detail }, event.origin);
    const state = (value) => send({ state: value });
    let failed = false;
    const fail = (value) => {
      if (failed) return;
      failed = true;
      state(value);
    };
    addEventListener('keydown', key => {
      if (key.key === 'Escape' && !key.defaultPrevented) state('close');
    });
    try {
      const theme = event.data.dark === true ? 'dark' : 'light';
      const locale = event.data.locale === 'zh-CN' ? 'zh-CN' : 'en-US';
      document.documentElement.lang = locale;
      document.body.style.colorScheme = theme;
      await loadSdk();
      const sdk = window.webComponent;
      sdk.onError(() => fail('error'));
      sdk.onAuthError(() => fail('auth-error'));
      await sdk.config({ ...auth, theme, locale });
      if (failed) return;
      if (kind === 'selector') {
        const width = Math.max(200, Math.min(580, root.clientWidth));
        component = sdk.render('Selector', {
          searchEntityTypes: [7],
          searchFilter: { docFilter: { type: [1, 7, 8], onlyTitle: false } },
          triggerWidth: width, panelWidth: width, panelHeight: Math.max(160, Math.min(340, innerHeight - 58)),
          placement: 'bottom',
          placeholder: locale === 'zh-CN' ? '搜索文档或知识库' : 'Search documents and wiki',
          onSelect: (result) => {
            if (result?.type !== 'doc' && result?.type !== 'wiki') return;
            const text = (value, length) => typeof value === 'string' ? value.slice(0, length) : undefined;
            const bounded = (value, length) => typeof value === 'string' && value.length <= length ? value : undefined;
            send({ state: 'selected', title: text(result.title, 500), url: bounded(result.entity?.url, 2048),
              docUrl: bounded(result.entity?.docUrl, 2048), ownerId: bounded(result.entity?.ownerId, 128), ownerName: text(result.entity?.ownerName, 180) });
          },
        }, root);
        addEventListener('message', function focus(message) {
          if (message.source !== parent || message.origin !== event.origin || message.data?.type !== 'yard-feishu-web-component-focus') return;
          removeEventListener('message', focus);
          root.querySelector('input')?.focus();
        });
      } else {
        if (typeof member !== 'string' || !/^ou_[A-Za-z0-9_-]{1,124}$/.test(member)) { state('error'); return; }
        component = sdk.render('UserProfile', { openId: member }, root);
      }
      if (!failed) state('ready');
    } catch { fail('error'); }
  }
  addEventListener('message', mount);
  addEventListener('pagehide', release, { once: true });
})();
</script></html>`;
}
