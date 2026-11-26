"""Read single members out of a remote zip with HTTP range requests.

The MPS-ATLAS grid is published as two 9.5 GB zips. A star needs a few dozen
2 MB files from one of them, so the central directory is read once (and
cached as JSON), and each member is then fetched by its byte range.
"""
import io
import json
import os
import struct
import time
import urllib.error
import urllib.request
import zipfile
import zlib

UA = {"User-Agent": "python-urllib"}
BLOCK = 4 << 20


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def resolve(url):
    """Follow the Dataverse redirect to its presigned object-store URL."""
    try:
        urllib.request.build_opener(_NoRedirect).open(urllib.request.Request(url, headers=UA), timeout=60)
    except urllib.error.HTTPError as e:
        if e.code in (301, 302, 303, 307):
            return e.headers["Location"]
        raise
    return url


class Remote:
    def __init__(self, url):
        self.src = url
        self.url = resolve(url)

    def get(self, start, end):
        """Bytes [start, end] inclusive, retrying and re-signing as needed."""
        for attempt in range(8):
            try:
                req = urllib.request.Request(self.url, headers={**UA, "Range": f"bytes={start}-{end}"})
                data = urllib.request.urlopen(req, timeout=60).read()
                if len(data) == end - start + 1:
                    return data
            except urllib.error.HTTPError as e:
                if e.code == 403:  # the presigned URL has expired
                    self.url = resolve(self.src)
            except Exception:
                pass
            time.sleep(1 + attempt)
        raise IOError(f"could not read bytes {start}-{end}")


class _File(io.RawIOBase):
    """Seekable view of a Remote, fetched in cached blocks."""

    def __init__(self, remote, size):
        self.r, self.size, self.pos, self.blocks = remote, size, 0, {}

    def seekable(self):
        return True

    def readable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else self.pos + off if whence == 1 else self.size + off
        return self.pos

    def readinto(self, b):
        if self.pos >= self.size:
            return 0
        k = self.pos // BLOCK
        if k not in self.blocks:
            self.blocks[k] = self.r.get(k * BLOCK, min((k + 1) * BLOCK, self.size) - 1)
        chunk = self.blocks[k][self.pos - k * BLOCK:][: len(b)]
        b[: len(chunk)] = chunk
        self.pos += len(chunk)
        return len(chunk)


def index(remote, size, cache, keep=lambda name: True):
    """{name: [header_offset, compressed_size, method]} for the wanted members."""
    if os.path.exists(cache):
        return json.load(open(cache))
    z = zipfile.ZipFile(io.BufferedReader(_File(remote, size), buffer_size=BLOCK))
    out = {i.filename: [i.header_offset, i.compress_size, i.compress_type] for i in z.infolist() if keep(i.filename)}
    json.dump(out, open(cache, "w"))
    return out


def member(remote, entry):
    """Fetch and decompress one member from its index entry."""
    offset, csize, method = entry
    head = remote.get(offset, offset + 29)
    nlen, xlen = struct.unpack("<HH", head[26:30])
    start = offset + 30 + nlen + xlen
    raw = remote.get(start, start + csize - 1)
    return raw if method == 0 else zlib.decompress(raw, -15)
