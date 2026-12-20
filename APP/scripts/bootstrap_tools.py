"""Download the pinned NDK into this project without changing global SDK settings."""
from pathlib import Path
import hashlib
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / '.tools'
TOOLS.mkdir(exist_ok=True)
ARCHIVE = TOOLS / 'android-ndk-r28c-windows.zip'
URL = 'https://dl.google.com/android/repository/android-ndk-r28c-windows.zip'
EXPECTED_SHA1 = '086bba43ff2f5eb0e387b15c8278bb4e0d89ba1d'
NDK = TOOLS / 'android-ndk-r28c'

if not (NDK / 'source.properties').is_file():
    if not ARCHIVE.exists():
        print('Downloading Android NDK r28c', flush=True)
        urllib.request.urlretrieve(URL, ARCHIVE.with_suffix('.download'))
        ARCHIVE.with_suffix('.download').rename(ARCHIVE)
    digest = hashlib.file_digest(ARCHIVE.open('rb'), 'sha1').hexdigest()
    if digest != EXPECTED_SHA1:
        raise SystemExit('NDK archive checksum mismatch')
    print('Archive checksum verified, extracting', flush=True)
    with zipfile.ZipFile(ARCHIVE) as z:
        for item in z.infolist():
            target = (TOOLS / item.filename).resolve()
            if not target.is_relative_to(TOOLS.resolve()):
                raise SystemExit('Unsafe archive member')
        z.extractall(TOOLS)
print((NDK / 'source.properties').read_text(), flush=True)
