"""Resolve and verify the files declared by a software update manifest."""

import json
from pathlib import Path
from urllib.parse import unquote, urlsplit


# (entry, URL field, size field, digest field)
ARTIFACT_FIELDS = {
    kind: (kind, "url", "size", "sha256")
    for kind in ("hotPatch", "windows", "windowsPortable", "android", "androidTablet", "ios")
}
ARTIFACT_FIELDS["iosPwa"] = ("ios", "pwaUrl", "pwaSize", "pwaSha256")


def read_update_manifest(path):
    try:
        with open(path, encoding="utf-8-sig") as stream:
            manifest = json.load(stream)
    except (OSError, ValueError):
        return {}
    if not isinstance(manifest, dict):
        return {}
    wrapped = manifest.get("appUpdate")
    return wrapped if isinstance(wrapped, dict) else manifest


def verified_artifacts(root, manifest, sha256_file):
    """Yield local paths for declared artifacts of the manifest's own version."""
    base = Path(root).resolve()
    version = str(manifest.get("version") or "")
    for kind, (entry_key, url_key, size_key, hash_key) in ARTIFACT_FIELDS.items():
        entry = manifest.get(entry_key)
        if not isinstance(entry, dict) or str(entry.get("version") or version) != version:
            continue
        if not isinstance(entry.get(url_key), str):
            continue
        try:
            url_path = unquote(urlsplit(entry[url_key]).path).lstrip("/")
            parts = url_path.split("/")
            if "updates" in parts:
                parts = parts[parts.index("updates") + 1:]
            elif not parts[0].startswith("v") or len(parts) == 1:
                # Older static manifests may use a CDN base URL before the filename.
                parts = parts[-1:]
            if not parts or any(part in ("", ".", "..") or any(c in part for c in "\\:\0") for part in parts):
                continue
            path = base.joinpath(*parts).resolve()
            if not path.is_relative_to(base):
                continue
            size = path.stat().st_size
            if size != int(entry.get(size_key) or 0):
                continue
            digest = sha256_file(path)
        except (OSError, TypeError, ValueError):
            continue
        if digest == str(entry.get(hash_key) or "").lower():
            yield kind, path.relative_to(base).as_posix(), size, digest
