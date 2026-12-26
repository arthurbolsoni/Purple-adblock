"""Edge + nodriver for the level 2 and 3 tests (docs/tests.md, "Browser setup"); PURPLE_BROWSER runs another Chromium
browser instead (Brave on Linux for T-825).

- Profile: ~/nodriver/profile-edge-purple, used only by these tests.
- Modes: `extension` loads the unpacked Chromium build and nothing else; `userscript` runs with every
  extension off and injects the built userscript at document start in the main world; `record` runs
  with every extension off and without Purple.
- On Windows, Edge starts on a separate hidden Win32 desktop (not headless): no window on the user's
  screen, no physical input. Elsewhere the browser runs headless (--headless=new) unless `visible`, with the user
  agent of its headed build. nodriver drives it through CDP, and pages get focus emulation.
- Page state is read as JSON. No screenshots.
"""
import asyncio
import atexit
import ctypes
import json
import os
import socket
import subprocess
import time
import uuid

import nodriver as uc
import psutil

import twitch_selectors as sel

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
EDGE = r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
# PURPLE_BROWSER: another Chromium browser's executable, e.g. /opt/brave-bin/brave
BROWSER = os.environ.get('PURPLE_BROWSER') or EDGE
BROWSER_NAME = os.path.basename(BROWSER).lower()
BRAVE = BROWSER_NAME.startswith('brave')
# the browser's extensions page: Brave opens chrome:// pages as brave://
EXTENSIONS_PAGE = 'edge://extensions' if BROWSER_NAME.startswith('msedge') else 'chrome://extensions'
PROFILE = os.path.expanduser('~/nodriver/profile-edge-purple')
# logged in to Twitch (TR-007), apart from PROFILE so the logged-out runs keep their conditions:
# python e2e/run.py <scenario> --profile ~/nodriver/profile-edge-purple-login
LOGIN_PROFILE = os.path.expanduser('~/nodriver/profile-edge-purple-login')
# PURPLE_EXTENSION_BUILD: another unpacked build, for instance an older commit's (T-806)
EXTENSION_BUILD = os.environ.get('PURPLE_EXTENSION_BUILD') or os.path.join(REPO, 'dist', 'purple-adblock-chromium')
# seconds for the extensions page to list the unpacked build as enabled; a fresh profile took over 20 s twice in about 30 runs
EXTENSION_WAIT = 45
USERSCRIPT_BUILD = os.path.join(REPO, 'dist', 'purpleadblocker.user.js')
MODES = ('extension', 'userscript', 'record', 'sim')
# level 2 (mode "sim"): every host but 127.0.0.1 fails to resolve, so a request the Fetch bridge does not answer from
# sim/ fails instead of reaching Twitch (docs/tests.md, "Level 2"; T-009)
SIM_HOST_RULES = '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'
WARM_UP_MARKER = 'purple-e2e-warm-up'  # in the profile directory, written after the warm-up launch

# on the extensions page: turns developer mode on and reads it back; null until the page's API is there
DEVELOPER_MODE = """(() => {
  const api = window.chrome && chrome.developerPrivate;
  if (!api) return null;
  return new Promise((resolve) =>
    api.updateProfileConfiguration({ inDeveloperMode: true }, () =>
      api.getProfileConfiguration((config) => resolve(config.inDeveloperMode === true || null))));
})()"""

# `bun run e2e:build` runs the same commands
BUILD_COMMANDS = [
    ['bun', 'serviceWorker/build.ts'],
    ['bun', 'cli/build.ts', 'dev'],
    ['bun', 'platform/tampermonkey/build.js', 'dist/purpleadblocker.user.js'],
]

# Userscript header: @match *://*.twitch.tv/*
USERSCRIPT_MATCH = r'^https?:\/\/([^/]+\.)?twitch\.tv\/'

def _read(name):
    with open(os.path.join(os.path.dirname(__file__), name), encoding='utf-8') as f:
        return f.read()


# recorder.js with e2e/worker-logger.js and e2e/mse-hook.js inserted as a string (prepended to every worker script),
# then mse-hook.js for the page itself
MSE_HOOK = _read('mse-hook.js')
RECORDER = _read('recorder.js').replace('__WORKER_LOGGER__', json.dumps(_read('worker-logger.js') + '\n' + MSE_HOOK)) + '\n' + MSE_HOOK


def browser_args(mode, extension=EXTENSION_BUILD):
    """Edge flags per mode. Every mode: no component extensions with background pages, no sync (a
    fresh profile signs in to the Windows Microsoft account on its own and syncs the account's
    extensions and history), no sound out of the speakers (the page still sees an unmuted <video>), no player on the
    desktop's media controls (T-828)."""
    if mode not in MODES:
        raise ValueError(f'unknown mode {mode!r}; expected one of {MODES}')
    args = ['--lang=en-US', '--accept-lang=en-US', '--window-size=1400,950',
            '--disable-component-extensions-with-background-pages', '--disable-sync', '--mute-audio']
    # The last --disable-features wins, so nodriver's own two stay in it. T-828: without HardwareMediaKeyHandling a
    # page playing sound is a player on the desktop's media controls (MPRIS on Linux), even headless and with
    # --mute-audio, and media keys, Bluetooth earbuds and audio device changes paused it
    features = ['IsolateOrigins', 'site-per-process', 'HardwareMediaKeyHandling']
    if mode == 'extension':
        # Chromium 137 and later ignore --load-extension unless DisableLoadExtensionCommandLineSwitch is off
        args += [f'--load-extension={extension}', f'--disable-extensions-except={extension}']
        features.append('DisableLoadExtensionCommandLineSwitch')
    else:
        args.append('--disable-extensions')
    args.append('--disable-features=' + ','.join(features))
    if mode == 'sim':
        args.append(SIM_HOST_RULES)
    if BRAVE:
        # a new profile gets Shields' filter lists through the component updater: without it Shields blocks nothing,
        # and only Purple acts on twitch.tv
        args.append('--disable-component-update')
    # PURPLE_EDGE_ARGS: more flags, separated by '|' (T-806: a host made unreachable with --host-resolver-rules)
    args += [a for a in os.environ.get('PURPLE_EDGE_ARGS', '').split('|') if a]
    return args


def userscript_source(path=USERSCRIPT_BUILD):
    """The built userscript, run only on the pages its @match covers. `Page.addScriptToEvaluateOnNewDocument`
    runs it in the main world before any page script, like Tampermonkey with `@run-at document-start`
    and `@grant none`."""
    with open(path, encoding='utf-8') as f:
        script = f.read()
    return f'if (/{USERSCRIPT_MATCH}/.test(location.href)) (function () {{\n{script}\n}})();'


# --- processes ----------------------------------------------------------------------------

def profile_processes(profile=PROFILE):
    """The browser's processes (msedge.exe by default) whose command line contains the profile directory name."""
    marker = os.path.basename(os.path.normpath(profile)).lower()
    found = []
    for p in psutil.process_iter(['name', 'cmdline']):
        try:
            if (p.info['name'] or '').lower() != BROWSER_NAME:
                continue
            if any(marker in arg.lower() for arg in p.info['cmdline'] or []):
                found.append(p)
        except psutil.Error:
            pass
    return found


def stop_leftovers(profile=PROFILE):
    """Stops Edge processes left on this profile by an earlier run (and only those). A leftover
    instance holds the profile, and the next launch fails or hands the URL to it."""
    procs = profile_processes(profile)
    for p in procs:
        try:
            p.kill()
        except psutil.Error:
            pass
    psutil.wait_procs(procs, timeout=10)
    return [p.pid for p in procs]


def _free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def _wait_port(port, alive, timeout=30):
    start = time.time()
    while time.time() - start < timeout:
        with socket.socket() as s:
            if s.connect_ex(('127.0.0.1', port)) == 0:
                return
        if not alive():
            raise RuntimeError('the browser exited before opening the CDP port (profile held by another process?)')
        time.sleep(0.25)
    raise TimeoutError(f'CDP port {port} did not open in {timeout}s')


class HiddenDesktop:
    """A second desktop in the user's window station (CreateDesktopW). It is never shown and gets
    no keyboard or mouse input. Processes started with STARTUPINFO.lpDesktop pointing to it, and
    their children, create their windows there."""

    def __init__(self):
        from ctypes import wintypes as wt
        self._wt = wt
        self._user32 = ctypes.WinDLL('user32', use_last_error=True)
        self._kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
        self._user32.CreateDesktopW.restype = wt.HANDLE
        self._user32.CreateDesktopW.argtypes = [wt.LPCWSTR, wt.LPCWSTR, ctypes.c_void_p, wt.DWORD, wt.DWORD, ctypes.c_void_p]
        self._user32.CloseDesktop.argtypes = [wt.HANDLE]
        self.name = f'purple-e2e-{uuid.uuid4().hex[:8]}'
        self.handle = self._user32.CreateDesktopW(self.name, None, None, 0, 0x10000000, None)  # GENERIC_ALL
        if not self.handle:
            raise ctypes.WinError(ctypes.get_last_error())

    def spawn(self, cmdline):
        wt = self._wt

        class STARTUPINFOW(ctypes.Structure):
            _fields_ = [
                ('cb', wt.DWORD), ('lpReserved', wt.LPWSTR), ('lpDesktop', wt.LPWSTR), ('lpTitle', wt.LPWSTR),
                ('dwX', wt.DWORD), ('dwY', wt.DWORD), ('dwXSize', wt.DWORD), ('dwYSize', wt.DWORD),
                ('dwXCountChars', wt.DWORD), ('dwYCountChars', wt.DWORD), ('dwFillAttribute', wt.DWORD),
                ('dwFlags', wt.DWORD), ('wShowWindow', wt.WORD), ('cbReserved2', wt.WORD),
                ('lpReserved2', ctypes.c_void_p), ('hStdInput', wt.HANDLE), ('hStdOutput', wt.HANDLE),
                ('hStdError', wt.HANDLE),
            ]

        class PROCESS_INFORMATION(ctypes.Structure):
            _fields_ = [('hProcess', wt.HANDLE), ('hThread', wt.HANDLE), ('dwProcessId', wt.DWORD), ('dwThreadId', wt.DWORD)]

        si = STARTUPINFOW()
        si.cb = ctypes.sizeof(si)
        si.lpDesktop = f'WinSta0\\{self.name}'
        pi = PROCESS_INFORMATION()
        if not self._kernel32.CreateProcessW(None, ctypes.create_unicode_buffer(cmdline), None, None, False, 0, None,
                                             None, ctypes.byref(si), ctypes.byref(pi)):
            raise ctypes.WinError(ctypes.get_last_error())
        self._kernel32.CloseHandle(pi.hThread)
        self._kernel32.CloseHandle(pi.hProcess)
        return pi.dwProcessId

    def close(self):
        if self.handle:
            self._user32.CloseDesktop(self.handle)
            self.handle = None


# --- session ------------------------------------------------------------------------------

class Session:
    """One Edge instance on the dedicated profile, in one mode, driven by nodriver."""

    def __init__(self, browser, mode, profile, pid, desktop):
        self.browser, self.mode, self.profile, self.pid, self.desktop = browser, mode, profile, pid, desktop
        self.tab = browser.main_tab
        self.observations = []  # what Twitch's server did, per page load (scenarios.common.observe_server)
        self._closed = False
        atexit.register(self._kill)

    async def prepare(self, tab):
        """Focus emulation, the state recorder and, in userscript mode, the userscript; every later
        document in this tab gets the scripts before any page script."""
        await tab.send(uc.cdp.page.enable())
        await tab.send(uc.cdp.emulation.set_focus_emulation_enabled(enabled=True))
        await tab.send(uc.cdp.page.add_script_to_evaluate_on_new_document(source=RECORDER))
        if self.mode == 'userscript':
            await tab.send(uc.cdp.page.add_script_to_evaluate_on_new_document(source=userscript_source()))

    async def navigate(self, url, tab=None):
        await (tab or self.tab).send(uc.cdp.page.navigate(url))

    async def click(self, x=20, y=20):
        """A real click on the page through CDP: the browser counts it as the viewer's activation (sound allowed)."""
        for kind in ('mousePressed', 'mouseReleased'):
            await self.tab.send(uc.cdp.input_.dispatch_mouse_event(type_=kind, x=x, y=y, button=uc.cdp.input_.MouseButton.LEFT, click_count=1))

    async def close(self):
        if self._closed:
            return
        try:
            await asyncio.wait_for(self.browser.connection.send(uc.cdp.browser.close()), 5)
        except Exception:
            pass  # the connection drops while the browser closes
        await asyncio.to_thread(psutil.wait_procs, [p for p in [_process(self.pid)] if p], 10)
        self._kill()
        atexit.unregister(self._kill)

    def _kill(self):
        if self._closed:
            return
        self._closed = True
        stop_leftovers(self.profile)
        if self.desktop:
            self.desktop.close()


def _process(pid):
    try:
        return psutil.Process(pid)
    except psutil.Error:
        return None


async def launch(mode, profile=PROFILE, visible=False, warm_up=True, debug=False):
    """Starts Edge on the dedicated profile in `mode` and returns a prepared Session. In extension mode the build's
    `debug` setting is set to `debug` (the profile keeps it between runs); the userscript always runs with defaults."""
    profile = os.path.abspath(profile)
    _check_build(mode)
    stop_leftovers(profile)
    marker = os.path.join(profile, WARM_UP_MARKER)
    if warm_up and not os.path.exists(marker):
        # Edge keeps an unpacked extension from the command line enabled after the profile's first launch
        # only in developer mode (docs/findings/2026-10-07-e2e-harness.md)
        warm = await launch(mode, profile, visible, warm_up=False)
        try:
            await warm.navigate(EXTENSIONS_PAGE)
            on = await wait_for(warm.tab, DEVELOPER_MODE, timeout=20)
        finally:
            await warm.close()
        if not on:
            raise RuntimeError(f'warm-up: developer mode did not turn on in {profile}')
        with open(marker, 'w', encoding='utf-8') as f:
            f.write('developer mode on\n')

    headless = os.name != 'nt' and not visible
    args = browser_args(mode) + ([f'--user-agent={headed_user_agent()}'] if headless else [])
    config = uc.Config(user_data_dir=profile, browser_executable_path=BROWSER, headless=headless, browser_args=args)
    config.host, config.port = '127.0.0.1', _free_port()
    desktop = None
    if os.name == 'nt' and not visible:
        desktop = HiddenDesktop()
        pid = desktop.spawn(subprocess.list2cmdline([BROWSER, *config()]))
    elif os.name == 'nt':
        pid = subprocess.Popen(subprocess.list2cmdline([BROWSER, *config()])).pid
    else:
        pid = subprocess.Popen([BROWSER, *config()], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).pid
    try:
        _wait_port(config.port, lambda: psutil.pid_exists(pid))
        browser = await uc.Browser.create(config=config)
    except BaseException:
        stop_leftovers(profile)
        if desktop:
            desktop.close()
        raise
    session = Session(browser, mode, profile, pid, desktop)
    await session.prepare(session.tab)
    if mode == 'extension' and warm_up:
        await set_extension_settings(session, debug=debug)
    return session


def headed_user_agent():
    """The user agent of the browser's headed build (headless says HeadlessChrome), from its --version line, e.g.
    "Brave Browser 156.1.98.60": the reduced Chrome user agent of that major version."""
    line = subprocess.run([BROWSER, '--version'], capture_output=True, text=True, timeout=30).stdout
    major = next((word.split('.')[0] for word in line.split() if word[:1].isdigit()), None)
    if not major:
        raise RuntimeError(f'no version in {line!r}')
    return f'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{major}.0.0.0 Safari/537.36'


# on the extensions page: id of the unpacked Purple build; null until the page's API is there
EXTENSION_ID = """(() => {
  const api = window.chrome && chrome.developerPrivate;
  if (!api) return null;
  return new Promise((resolve) => api.getExtensionsInfo({ includeDisabled: true }, (list) => {
    const build = list.find((e) => e.location === "UNPACKED" && e.state === "ENABLED");
    resolve(build ? build.id : null);
  }));
})()"""


async def set_extension_settings(session, **settings):
    """chrome.storage.local.set on the unpacked build, from its popup page in a new tab."""
    await session.navigate(EXTENSIONS_PAGE)
    extension = await wait_for(session.tab, EXTENSION_ID, timeout=EXTENSION_WAIT)
    if not extension:
        raise RuntimeError('the unpacked Purple build is not enabled')
    await _store(session, extension, settings)
    await session.navigate('about:blank')


async def set_storage(session, **settings):
    """set_extension_settings without touching the session's tab: the extensions page and the popup page open in
    tabs of their own, so a channel playing in the session's tab keeps playing (L3-07)."""
    page = await session.browser.get(EXTENSIONS_PAGE, new_tab=True)
    try:
        extension = await wait_for(page, EXTENSION_ID, timeout=EXTENSION_WAIT)
    finally:
        await page.close()
    if not extension:
        raise RuntimeError('the unpacked Purple build is not enabled')
    await _store(session, extension, settings)


async def _store(session, extension, settings):
    page = await session.browser.get(f'chrome-extension://{extension}/common/html/popup.html', new_tab=True)
    try:
        # the popup can be read before it is an extension page (chrome.storage undefined, seen once in L3-13): try again
        for attempt in range(4):
            try:
                await read(page, f'new Promise((resolve) => chrome.storage.local.set({json.dumps(settings)}, () => resolve(true)))')
                return
            except RuntimeError:
                if attempt == 3:
                    raise
                await page.sleep(2)
                await page.get(f'chrome-extension://{extension}/common/html/popup.html')
    finally:
        await page.close()


def _check_build(mode):
    needed = {'extension': os.path.join(EXTENSION_BUILD, 'manifest.json'), 'userscript': USERSCRIPT_BUILD}.get(mode)
    if needed and not os.path.exists(needed):
        raise FileNotFoundError(f'{needed} is missing; build first: bun run e2e:build')


def build():
    for cmd in BUILD_COMMANDS:
        subprocess.run(cmd, cwd=REPO, check=True, shell=os.name == 'nt')


# --- page state ---------------------------------------------------------------------------

async def read(tab, expression):
    """Evaluates `expression` in the page (a Promise is awaited) and returns its value through JSON.stringify."""
    result = await tab.evaluate(f'(async () => JSON.stringify((await (async () => {{ return ({expression}); }})()) ?? null))()',
                                await_promise=True, return_by_value=True)
    if not isinstance(result, str):
        raise RuntimeError(f'evaluate failed: {result}')
    return json.loads(result)


STATE = """(() => {
  const S = %s;
  const e2e = window.__e2e || { workers: [], messages: [], hookAt: null, workerLog: [] };
  const v = document.querySelector('video');
  const text = (q) => { const el = document.querySelector(q); return el ? el.innerText.trim().slice(0, 200) : null; };
  return {
    url: location.href,
    pageHook: typeof Worker === 'function' && Worker.toString().includes('[Purple]'),
    hookAt: e2e.hookAt,
    workers: e2e.workers,
    messages: e2e.messages,
    workerLog: e2e.workerLog || [],
    events: (window.__purple && window.__purple.events) || null,
    media: e2e.media || [],
    playlists: e2e.playlists || [],
    server: e2e.server || [],
    delivered: e2e.delivered || [],
    csai: e2e.csai || [],
    mse: e2e.mse || [],
    video: v ? { readyState: v.readyState, currentTime: Math.round(v.currentTime * 10) / 10, paused: v.paused, error: v.error && v.error.code } : null,
    adOverlay: !!document.querySelector(S.AD_OVERLAY),
    playerError: text(S.PLAYER_ERROR),
    contentGate: !!document.querySelector(S.CONTENT_GATE),
  };
})()"""


async def page_state(tab):
    return await read(tab, STATE % json.dumps(sel.as_dict()))


async def wait_for(tab, expression, timeout=30, interval=0.5):
    """Polls `expression` (a JSON value) until it is truthy; returns it, or None after `timeout` seconds."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        value = await read(tab, expression)
        if value:
            return value
        await tab.sleep(interval)
    return None
