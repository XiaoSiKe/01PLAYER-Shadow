#!/usr/bin/env python3
"""Administrator-installed policy; never execute a helper from an uploaded release."""
import os
import pathlib
import re
import shutil
import sys
import time

ASSET = re.compile(r'[\w.-]+-[\w-]{8}\.(?:m?js|css|woff2|png|svg|webp|jpe?g)(?:\.(?:br|gz))?\Z')
REVISION = re.compile(r'[a-f0-9]{40}\Z')


def maintain(base, mode, candidate):
    base = pathlib.Path(base).resolve()
    releases = base / 'releases'
    current = (base / 'current').resolve()
    candidate = pathlib.Path(candidate).resolve()
    if candidate.parent != releases or not REVISION.fullmatch(candidate.name):
        raise ValueError('Invalid release directory')
    cache = base / 'public-cache' / 'assets'
    if cache.is_symlink() or cache.parent.is_symlink():
        raise ValueError('Asset cache must not be a symlink')
    cache.mkdir(parents=True, exist_ok=True, mode=0o755)
    now = time.time()
    versions = [p for p in releases.iterdir() if not p.is_symlink() and p.is_dir() and REVISION.fullmatch(p.name)]
    if mode == 'cache':
        for version in versions:
            assets = version / 'dist' / 'assets'
            if not assets.is_dir() or assets.is_symlink():
                continue
            for source in assets.iterdir():
                if source.is_symlink() or not source.is_file() or not ASSET.fullmatch(source.name):
                    continue
                dest = cache / source.name
                if dest.is_symlink():
                    raise ValueError('Cached asset must not be a symlink')
                if not dest.exists():
                    shutil.copyfile(source, dest, follow_symlinks=False)
                    dest.chmod(0o644)
                os.utime(dest, (now, now))
    elif mode == 'prune':
        # Called only after verification: current, immediate rollback and the
        # three newest versions survive; every other release gets seven days.
        keep = {current, candidate, *sorted(versions, key=lambda p: p.stat().st_mtime, reverse=True)[:3]}
        for version in versions:
            if version not in keep and now - version.stat().st_mtime > 7 * 86400:
                shutil.rmtree(version)
        for asset in cache.iterdir():
            if not asset.is_symlink() and asset.is_file() and ASSET.fullmatch(asset.name) and now - asset.stat().st_mtime > 30 * 86400:
                asset.unlink()
    else:
        raise ValueError('Expected cache or prune')


if __name__ == '__main__':
    maintain(*sys.argv[1:])
