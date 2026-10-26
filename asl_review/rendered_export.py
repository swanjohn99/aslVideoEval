"""Bounded streaming and container checks for browser-rendered MP4 uploads."""
from .store import ReviewError


def receive_mp4(stream, length, destination):
    with destination.open('xb') as target:
        remaining = length
        while remaining:
            block = stream.read(min(1024 * 1024, remaining))
            if not block:
                raise ReviewError('The rendered video upload was interrupted. Export again.')
            target.write(block)
            remaining -= len(block)
    # Check box bounds without decoding or loading the whole upload into memory.
    boxes = set()
    with destination.open('rb') as source:
        offset = 0
        while offset < length:
            header = source.read(8)
            if len(header) != 8:
                raise ReviewError('The rendered MP4 is incomplete.')
            size, kind = int.from_bytes(header[:4], 'big'), header[4:]
            minimum = 8
            if size == 1:
                extended = source.read(8)
                if len(extended) != 8:
                    raise ReviewError('The rendered MP4 is incomplete.')
                size = int.from_bytes(extended, 'big')
                minimum = 16
            elif size == 0:
                size = length - offset
            if size < minimum or offset + size > length or (kind in (b'ftyp', b'moov', b'mdat') and size == minimum):
                raise ReviewError('The rendered MP4 has invalid media data.')
            if offset == 0 and kind != b'ftyp':
                raise ReviewError('A rendered MP4 video is required.')
            boxes.add(kind)
            offset += size
            source.seek(offset)
    if not {b'ftyp', b'moov', b'mdat'} <= boxes:
        raise ReviewError('The rendered MP4 is missing its video or seek index.')
