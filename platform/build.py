#!/usr/bin/env python3
"""Make the platform (multi-school, sign-in, paywall) build from the live index.html.

The live app stays as it is. This reads main's index.html and writes platform/dist/index.html:
  - swaps the single-team data shim for platform/web/shim.js (scoped to the parent's school),
  - holds the app script back (type text/mt-app) until platform/web/gate.js signs the parent in,
  - takes the tracked wrestler from the parent's own follow instead of a shared config doc.
Every anchor must match exactly once, so a change in index.html fails the build instead of shipping a bad patch.

Usage: build.py --url https://<staging>.supabase.co --key sb_publishable_... [--pay https://buy.stripe.com/...]
"""
import argparse, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

def once(s, old, new, label):
    n = s.count(old)
    if n != 1:
        sys.exit(f'build failed: anchor "{label}" found {n} times (expected 1)')
    return s.replace(old, new)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--url', required=True)
    ap.add_argument('--key', required=True)
    ap.add_argument('--pay', default='')
    ap.add_argument('--src', default=os.path.join(ROOT, 'index.html'))
    ap.add_argument('--out', default=os.path.join(HERE, 'dist', 'index.html'))
    a = ap.parse_args()
    if a.key.startswith('sb_secret') or 'service_role' in a.key:
        sys.exit('build failed: use the publishable key, never a secret key')
    src = open(a.src, encoding='utf-8').read()
    shim = open(os.path.join(HERE, 'web', 'shim.js'), encoding='utf-8').read()
    gate = open(os.path.join(HERE, 'web', 'gate.js'), encoding='utf-8').read()

    # 1. the first <script> is the live data shim; replace it whole
    m = list(re.finditer(r'<script>\n// MatTime public build.*?</script>', src, re.S))
    if len(m) != 1:
        sys.exit(f'build failed: live shim block found {len(m)} times')
    cfg = 'window.MT_CONFIG=' + json.dumps({'url': a.url, 'key': a.key}) + ';window.MT_PLATFORM=' + json.dumps({'payLink': a.pay}) + ';'
    # the shim needs the signed-in parent, so the gate runs it just before the app
    src = src[:m[0].start()] + '<script>\n' + cfg + '\n</script>\n<script type="text/mt-app">\n' + shim + '\n</script>' + src[m[0].end():]

    # 2. hold the app until the gate starts it
    idx = src.index('</script>', src.index('text/mt-app', m[0].start())) + len('</script>')
    rest = src[idx:]
    rest = once(rest, '\n<script>\n', '\n<script type="text/mt-app">\n', 'app script tag')
    rest = rest.replace("View only: PIN needed to make changes", "View only: your team editor updates sheets")
    src = src[:idx] + rest

    # 3. the tracked wrestler is the parent's own follow
    src = once(src, "let ALERT_NAME='Oliver Swenson'", "let ALERT_NAME=(window.MT_AUTH&&window.MT_AUTH.follow)||''", 'ALERT_NAME')
    src = once(src, "if(typeof x.name==='string'&&x.name.trim()) ALERT_NAME=x.name.trim();", '', 'config/notify name override')

    # 4. the gate runs last, after the held app script exists in the page
    src = once(src, '</body></html>', '<script>\n' + gate + '\n</script>\n</body></html>', 'end of body')

    os.makedirs(os.path.dirname(a.out), exist_ok=True)
    open(a.out, 'w', encoding='utf-8').write(src)
    print('wrote', a.out, len(src), 'bytes')

if __name__ == '__main__':
    main()
