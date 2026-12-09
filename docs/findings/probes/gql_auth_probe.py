"""The Authorization header of twitch.tv's own GQL requests on a page that is not logged in (T-859).

Chromium (PURPLE_BROWSER) on a new temporary profile, record mode (no Purple), headless and muted: open the directory,
then the first directory channel that plays, and read the request headers of every page request to gql.twitch.tv
(CDP Network). Prints, per distinct Authorization value, how many requests carried it; a value that looks like a
credential (more than 12 characters after "OAuth ") is cut to its first 6 characters. Purple's F-41 reads the page's
GQL headers (F-05) and counts the page as logged in when they carry a non-empty Authorization.

    python docs/findings/probes/gql_auth_probe.py
"""
import asyncio
import collections
import os
import shutil
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', '..', 'e2e'))
import lib  # noqa: E402
import nodriver as uc  # noqa: E402
from scenarios import common  # noqa: E402


def shown(value):
    if value is None:
        return '<absent>'
    rest = value[len('OAuth '):] if value.startswith('OAuth ') else None
    if rest is not None and len(rest) > 12:
        return 'OAuth ' + rest[:6] + '…'
    return repr(value)


async def main():
    profile = tempfile.mkdtemp(prefix='purple-e2e-gqlauth-')
    seen = collections.Counter()
    session = None
    try:
        session = await lib.launch('record', profile=profile)
        tab = session.tab

        def on_request(event):
            request = event.request
            if 'gql.twitch.tv' in request.url and request.method == 'POST':
                headers = {k.lower(): v for k, v in dict(request.headers).items()}
                seen[shown(headers.get('authorization'))] += 1

        tab.add_handler(uc.cdp.network.RequestWillBeSent, on_request)
        await tab.send(uc.cdp.network.enable())
        channels = await common.directory_channels(session)
        channel, outcome, _ = await common.open_channel(session, channels)
        await asyncio.sleep(10)
        print('channel opened:', bool(channel), outcome)
        for value, count in seen.most_common():
            print(f'{count:4} GQL requests with Authorization {value}')
    finally:
        if session is not None:
            await session.close()
        shutil.rmtree(profile, ignore_errors=True)


if __name__ == '__main__':
    asyncio.run(main())
