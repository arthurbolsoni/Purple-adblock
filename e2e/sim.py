"""Level 2 glue (T-009): the sim/ server process and the bridge that answers Twitch's hostnames from it, CDP Fetch on
Chromium and WebDriver BiDi's network interception on Firefox (T-883).

The isolated page (sim/page/index.html) is served by sim/ on 127.0.0.1. Every request from the page or its workers to
`*.twitch.tv`, `*.ttvnw.net` or `*.live-video.net` is paused by Fetch at the request stage and forwarded to sim/ with
the original URL in `X-Sim-Url`; sim/'s answer goes back with Fetch.fulfillRequest. Purple sees Twitch's real URLs
and nothing reaches Twitch: the browser runs with every other host unresolvable (lib.SIM_HOST_RULES).
docs/findings/2026-10-08-level2-player-page.md has the probe this comes from.
"""
import asyncio
import base64
import json
import os
import socket
import subprocess
import time
import urllib.error
import urllib.request
from contextlib import asynccontextmanager
from urllib.parse import urldefrag, urlsplit

import firefox
import lib

cdp = lib.uc.cdp
SIM = os.path.join(lib.REPO, 'sim')
BINARY = os.path.join(SIM, 'target', 'release', 'sim.exe' if os.name == 'nt' else 'sim')
TWITCH_HOSTS = ('twitch.tv', 'ttvnw.net', 'live-video.net')
PATTERNS = ['*twitch.tv*', '*ttvnw.net*', '*live-video.net*']
# request headers not passed on to sim/ (connection-level, or set again by urllib)
DROPPED = {'host', 'content-length', 'connection', 'accept-encoding'}


def build():
    """cargo build --release for sim/, and the page's SDK bundle when it is missing."""
    subprocess.run(['cargo', 'build', '--release', '--quiet', '--manifest-path', os.path.join(SIM, 'Cargo.toml')], check=True)
    page = os.path.join(SIM, 'page')
    if not os.path.exists(os.path.join(page, 'ivs.js')):
        subprocess.run(['bun', 'install'], cwd=page, check=True)
        subprocess.run(['bun', 'run', 'build'], cwd=page, check=True)
    if not os.path.exists(os.path.join(SIM, 'media', 'live-720p')):
        subprocess.run(['cargo', 'run', '--release', '--quiet', '--manifest-path', os.path.join(SIM, 'Cargo.toml'), '--bin', 'media'], check=True)


def _free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class Sim:
    def __init__(self, port, process):
        self.port, self.process = port, process
        self.base = f'http://127.0.0.1:{port}'
        self.bridged = []  # (method, url, status) of every request answered through the bridge
        self.errors = []
        self.cancelled = []  # URLs the page cancelled before the answer reached it (not an error)
        self.bridges = []  # (tab, handler) of each bridge on Chromium, removed by unbridge
        self.intercepts = []  # (firefox.Firefox, intercept, data collector) of each bridge on Firefox

    def call(self, method, path, body=None):
        request = urllib.request.Request(self.base + path, data=body, method=method)
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, response.read()

    def load(self, name):
        status, body = self.call('POST', f'/_sim/scenario?name={name}', b'')
        if status != 200:
            raise RuntimeError(f'sim: {name}: {body!r}')

    def log(self):
        return json.loads(self.call('GET', '/_sim/log')[1])

    def page(self, channel='simchannel', purple=True, debug=True, extra=''):
        return f'{self.base}/page/index.html?channel={channel}&purple={1 if purple else 0}&debug={1 if debug else 0}{extra}'

    def forward(self, method, url, headers, body):
        """sim/'s answer to a request for a Twitch URL: (status, headers, body bytes)."""
        sent = {k: v for k, v in headers.items() if k.lower() not in DROPPED}
        sent['X-Sim-Url'] = url
        request = urllib.request.Request(self.base + '/', data=body, method=method, headers=sent)
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, dict(response.headers), response.read()
        except urllib.error.HTTPError as error:
            return error.code, dict(error.headers), error.read()

    async def bridge(self, tab):
        """Fetch on the tab (its workers included): Twitch's hosts answered from sim/, every other request continued."""
        if isinstance(tab, firefox.Tab):
            return await self.bridge_firefox(tab.browser)
        loop = asyncio.get_running_loop()
        tasks = set()

        async def answer(event):
            url = event.request.url
            host = urlsplit(url).hostname or ''
            try:
                if not any(host == h or host.endswith('.' + h) for h in TWITCH_HOSTS):
                    await tab.send(cdp.fetch.continue_request(event.request_id))
                    return
                body = event.request.post_data.encode('utf-8') if event.request.post_data else None
                status, headers, data = await loop.run_in_executor(None, self.forward, event.request.method, url, dict(event.request.headers or {}), body)
                self.bridged.append((event.request.method, url, status))
                entries = [cdp.fetch.HeaderEntry(name=k, value=v) for k, v in headers.items() if k.lower() not in ('content-length', 'connection', 'transfer-encoding', 'date')]
                await tab.send(cdp.fetch.fulfill_request(event.request_id, response_code=status, response_headers=entries, body=base64.b64encode(data).decode()))
            except Exception as error:
                # the page cancelled the request while sim/ answered it (the player restarting at a pause/play):
                # nothing is waiting for the answer
                if 'Invalid InterceptionId' in str(error):
                    self.cancelled.append(url)
                    return
                self.errors.append(f'{url[:120]}: {error}'[:300])
                try:
                    await tab.send(cdp.fetch.fail_request(event.request_id, cdp.network.ErrorReason.FAILED))
                except Exception:
                    pass

        def on_paused(event):
            task = asyncio.ensure_future(answer(event))
            tasks.add(task)
            task.add_done_callback(tasks.discard)

        tab.add_handler(cdp.fetch.RequestPaused, on_paused)
        self.bridges.append((tab, on_paused))
        await tab.send(cdp.fetch.enable(patterns=[cdp.fetch.RequestPattern(url_pattern=p, request_stage=cdp.fetch.RequestStage.REQUEST) for p in PATTERNS]))

    async def bridge_firefox(self, browser):
        """The same through BiDi: every request of the browser, its workers' too, held before it is sent; Twitch's hosts
        answered from sim/, the others continued. The body of a request is not in its event: a data collector has it."""
        loop = asyncio.get_running_loop()
        tasks = set()

        async def body_of(request):
            if request['method'] in ('GET', 'HEAD', 'OPTIONS') or not request.get('bodySize'):
                return None
            data = (await browser.send('network.getData', {'dataType': 'request', 'request': request['request']}))['bytes']
            return base64.b64decode(data['value']) if data['type'] == 'base64' else data['value'].encode('utf-8')

        async def answer(request):
            # BiDi gives the URL with its fragment (Purple asks gql.twitch.tv/gql#origin=twilight); CDP and the server do not
            url, held = urldefrag(request['url']).url, {'request': request['request']}
            host = urlsplit(url).hostname or ''
            try:
                if not any(host == h or host.endswith('.' + h) for h in TWITCH_HOSTS):
                    await browser.send('network.continueRequest', held)
                    return
                body = await body_of(request)
                headers = {h['name']: h['value'].get('value', '') for h in request['headers']}
                status, answered, data = await loop.run_in_executor(None, self.forward, request['method'], url, headers, body)
                self.bridged.append((request['method'], url, status))
                entries = [{'name': k, 'value': {'type': 'string', 'value': v}} for k, v in answered.items() if k.lower() not in ('content-length', 'connection', 'transfer-encoding', 'date')]
                await browser.send('network.provideResponse', {**held, 'statusCode': status, 'reasonPhrase': 'sim', 'headers': entries,
                                                               'body': {'type': 'base64', 'value': base64.b64encode(data).decode()}})
            except Exception as error:
                # cancelled by the page while sim/ answered it, or the browser closing: nothing is waiting for the answer
                if 'no such request' in str(error) or isinstance(error, ConnectionError):
                    self.cancelled.append(url)
                    return
                self.errors.append(f'{url[:120]}: {error}'[:300])
                try:
                    await browser.send('network.failRequest', held)
                except Exception:
                    pass

        def on_request(event):
            if not event.get('isBlocked'):
                return
            task = asyncio.ensure_future(answer(event['request']))
            tasks.add(task)
            task.add_done_callback(tasks.discard)

        browser.handlers['network.beforeRequestSent'] = on_request
        collector = (await browser.send('network.addDataCollector', {'dataTypes': ['request'], 'maxEncodedDataSize': 1_000_000}))['collector']
        await browser.send('session.subscribe', {'events': ['network.beforeRequestSent']})
        intercept = (await browser.send('network.addIntercept', {'phases': ['beforeRequestSent']}))['intercept']
        self.intercepts.append((browser, intercept, collector))

    async def unbridge(self):
        """Removes the bridge's handlers and Fetch: a tab bridged again for the next sim/ run (L2-08 runs four on one
        tab) would otherwise also answer from this one, stopped by then, and the page would not load."""
        for tab, handler in self.bridges:
            try:
                tab.remove_handler(cdp.fetch.RequestPaused, handler)
                await tab.send(cdp.fetch.disable())
            except Exception:
                pass
        self.bridges.clear()
        for browser, intercept, collector in self.intercepts:
            try:
                await browser.send('network.removeIntercept', {'intercept': intercept})
                await browser.send('network.removeDataCollector', {'collector': collector})
            except Exception:
                pass
            browser.handlers.pop('network.beforeRequestSent', None)
        self.intercepts.clear()


@asynccontextmanager
async def running(scenario):
    """sim/ on a free port with `scenario` (a file name in sim/scenarios without .json) loaded; stopped at the end."""
    # every run: cargo rebuilds only what changed, and a release binary older than sim/src served the L2-09 runs of
    # 2026-10-08 and 09 without the scenario's `lag` (T-815)
    build()
    port = _free_port()
    # PURPLE_BUNDLE: another build of Purple's page bundle for the isolated page (an older commit's serviceWorker/dist/bundle.js)
    bundle = ['--purple', os.environ['PURPLE_BUNDLE']] if os.environ.get('PURPLE_BUNDLE') else []
    process = subprocess.Popen([BINARY, '--port', str(port), *bundle], stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    sim = Sim(port, process)
    try:
        deadline = time.time() + 15
        while True:
            try:
                sim.call('GET', '/_sim/health')
                break
            except OSError:
                if time.time() > deadline or process.poll() is not None:
                    raise RuntimeError('sim did not start')
                await asyncio.sleep(0.2)
        sim.load(scenario)
        yield sim
    finally:
        await sim.unbridge()
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
