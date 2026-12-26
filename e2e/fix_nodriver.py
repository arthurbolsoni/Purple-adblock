"""nodriver 0.50.3 ships cdp/network.py in cp1252, which Python 3 does not read as source: saved again as UTF-8 (once;
a file that is UTF-8 already stays). Run after `pip install -r e2e/requirements.txt` (docs/tests.md, "Browser setup").
"""
import importlib.util
import pathlib

path = pathlib.Path(importlib.util.find_spec('nodriver').submodule_search_locations[0], 'cdp', 'network.py')
data = path.read_bytes()
try:
    data.decode('utf-8')
    print(f'{path}: UTF-8 already')
except UnicodeDecodeError:
    path.write_bytes(data.decode('cp1252').encode('utf-8'))
    print(f'{path}: saved as UTF-8')
