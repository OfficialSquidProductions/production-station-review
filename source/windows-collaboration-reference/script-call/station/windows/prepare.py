"""Stage pinned offline PDF and Windows runtime files without installing software."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import shutil
import tarfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[3]
BUILD = ROOT / 'build'
DESK = ROOT / 'desk'
PYTHON_URL = 'https://www.python.org/ftp/python/3.14.10/python-3.14.10-embed-amd64.zip'
PYTHON_SHA256 = '90905e64a840557d8c1bc4f5b74db3d7ee85e3ffb217611cac1c7813acea4159'
PYPDF_URL = ('https://files.pythonhosted.org/packages/18/42/'
             'a945f65cc61c739ec80f4112c4b78ed1791f25d33f45f19389c9c9e247e2/'
             'pypdf-6.20.0-py3-none-any.whl')
PYPDF_SHA256 = 'f003fc2014814d264fe7dd3f9d435c158e23e1a85a2233f87a0a2d6d21c914ad'


def download(url, algorithm, digest):
    cache = BUILD / 'windows-inputs' / url.rsplit('/', 1)[-1]
    cache.parent.mkdir(parents=True, exist_ok=True)

    def verified(file):
        return hashlib.new(algorithm, file.read_bytes()).digest() == digest

    if cache.exists() and verified(cache):
        return cache
    temporary = cache.with_suffix(cache.suffix + '.tmp')
    try:
        with urllib.request.urlopen(url, timeout=60) as response, temporary.open('wb') as out:
            shutil.copyfileobj(response, out)
        if not verified(temporary):
            raise ValueError(f'Digest mismatch for {cache.name}')
        temporary.replace(cache)
    finally:
        temporary.unlink(missing_ok=True)
    return cache


def prepare_pdfjs():
    vendor = DESK / 'web' / 'vendor'
    info = json.loads((vendor / 'manifest.json').read_text(encoding='utf8'))['pdfjs']
    archive = download(info['source'], 'sha512', base64.b64decode(info['integrity'].removeprefix('sha512-')))
    with tarfile.open(archive) as source:
        for name in ('pdf.min.mjs', 'pdf.worker.min.mjs'):
            relative = f'legacy/build/{name}'
            target = vendor / 'pdfjs' / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            with source.extractfile(f'package/{relative}') as item:
                target.write_bytes(item.read())


def prepare_runtime(runtime):
    python = download(PYTHON_URL, 'sha256', bytes.fromhex(PYTHON_SHA256))
    wheel = download(PYPDF_URL, 'sha256', bytes.fromhex(PYPDF_SHA256))
    with zipfile.ZipFile(python) as source:
        source.extractall(runtime)
    # The isolated CPython loader ignores host libraries and Python environment variables.
    (runtime / 'python314._pth').write_text('python314.zip\n.\n..\n', encoding='ascii')
    with zipfile.ZipFile(wheel) as source:
        source.extractall(runtime)


def main():
    options = argparse.ArgumentParser()
    options.add_argument('--pdfjs-only', action='store_true')
    args = options.parse_args()
    prepare_pdfjs()
    if args.pdfjs_only:
        return
    staging = BUILD / 'windows-runtime'
    staging.mkdir(parents=True, exist_ok=True)
    prepare_runtime(staging / 'python')


if __name__ == '__main__':
    main()
