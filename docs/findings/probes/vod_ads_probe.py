"""T-852 (F-47, F-48): what a video on demand page asks of the ad servers with Purple, and what the player shows.

Firefox (PURPLE_FIREFOX) with the Purple build, a new temporary profile per run (logged out), `debug` on. Per channel:
open /<channel>/videos?filter=archives, take the first /videos/<id> link, open it, and every SAMPLE_S for --seconds
read the <video> playing a blob: URL (currentTime, paused, size), the ad UI Twitch draws over the player, the requests
the page made to ad hosts that reached the network (resource timing), and Purple's debug events (`vodAdBlocked`,
`adOverlayHidden`). `--setting vodAdBlock=false` is the control.

    python docs/findings/probes/vod_ads_probe.py <out dir> <channel> [<channel> ...] [--seconds 90] [--setting KEY=JSON]
        [--profile DIR]

`--profile` runs on a kept profile (a copy of the logged-in test profile, as soak.py --profile), labelled "-in".

One line per sample in vod-<channel>-<label>.jsonl in the out dir (~/purple-recordings/..., never the repo).
"""
import argparse
import asyncio
import json
import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', '..', 'e2e'))
import firefox  # noqa: E402

SAMPLE_S = 5
STATE = r"""(() => {
  const video = [...document.querySelectorAll('video')].find((v) => String(v.currentSrc || '').startsWith('blob:'));
  const entries = performance.getEntriesByType('resource').filter((e) => /amazon-adsystem\.com|edge\.ads\.twitch\.tv/.test(e.name));
  const ads = entries.map((e) => e.name);
  const events = (window.__purple?.events ?? []).filter((e) => e.type === 'vodAdBlocked' || e.type === 'adOverlayHidden');
  const ui = ['[data-a-target="video-ad-label"]', '[data-a-target="video-ad-countdown"]', '[data-test-selector="ad-banner-default-text"]', '[data-test-selector="sda-wrapper"]']
    .filter((s) => document.querySelector(s));
  return {
    path: location.pathname,
    video: video ? { time: Math.round(video.currentTime * 10) / 10, paused: video.paused, width: video.videoWidth, height: video.videoHeight } : null,
    videos: document.querySelectorAll('video').length,
    adRequestsReached: ads.length,
    adHosts: [...new Set(ads.map((n) => { try { return new URL(n).hostname; } catch { return ''; } }))],
    adInitiators: entries.map((e) => { try { return e.initiatorType + ' ' + new URL(e.name).hostname + new URL(e.name).pathname; } catch { return e.initiatorType; } }),
    vodAdBlocked: events.filter((e) => e.type === 'vodAdBlocked').length,
    adOverlayHidden: events.filter((e) => e.type === 'adOverlayHidden').length,
    adUi: ui,
  };
})()"""


def setting(text):
    key, _, value = text.partition('=')
    return key, json.loads(value)


async def one(channel, args, label):
    settings = {'debug': True, **dict(args.setting or [])}
    browser = await firefox.Firefox.launch(settings=settings, profile=args.profile)
    path = os.path.join(args.out, f'vod-{channel.strip("/")}-{label}.jsonl')
    try:
        await browser.navigate(f'https://www.twitch.tv/{channel.strip("/")}/videos?filter=archives')
        link = None
        for _ in range(30):
            await asyncio.sleep(1)
            link = await browser.read(r"[...document.querySelectorAll('a[href*=\"/videos/\"]')].map((a) => a.getAttribute('href')).find((h) => /^\/videos\/\d+/.test(h)) ?? null")
            if link:
                break
        if not link:
            print(channel, 'no video on demand found')
            return
        url = 'https://www.twitch.tv' + re.match(r'^/videos/\d+', link).group(0)
        await browser.navigate(url)
        with open(path, 'w', encoding='utf-8') as out:
            for i in range(int(args.seconds / SAMPLE_S) + 1):
                await asyncio.sleep(SAMPLE_S)
                state = await browser.read(STATE)
                out.write(json.dumps({'t': (i + 1) * SAMPLE_S, 'url': url, **(state or {})}) + '\n')
                out.flush()
        print(channel, url, state)
    finally:
        await browser.close()


async def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('out')
    parser.add_argument('channels', nargs='+')
    parser.add_argument('--seconds', type=float, default=90)
    parser.add_argument('--setting', action='append', type=setting, metavar='KEY=JSON')
    parser.add_argument('--profile', help='a kept profile directory (logged in), as soak.py --profile')
    args = parser.parse_args()
    os.makedirs(args.out, exist_ok=True)
    label = ('-'.join(f'{k}-{v}' for k, v in (args.setting or [])) or 'default') + ('-in' if args.profile else '')
    for channel in args.channels:
        await one(channel, args, label)


if __name__ == '__main__':
    asyncio.run(main())
