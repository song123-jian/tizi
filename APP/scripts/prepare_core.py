"""Materialize the pinned upstream tree, leaving the desktop working tree untouched."""
from pathlib import Path
import subprocess
import zipfile
from apply_android_patches import apply

root = Path(__file__).resolve().parents[1]
source = root.parent / 'clash-party-validation' / 'mihomo-src'
commit = 'af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0'
vendor = root / 'core' / 'vendor' / 'mihomo'
if not vendor.exists():
    archive = root / '.tools' / 'mihomo-pinned.zip'
    subprocess.run(['git', '-C', str(source), 'archive', '--format=zip', '-o', str(archive), commit], check=True)
    vendor.mkdir(parents=True)
    with zipfile.ZipFile(archive) as z:
        z.extractall(vendor)
apply(root)
print(commit)
