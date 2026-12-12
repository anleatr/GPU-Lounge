"""Remove makehybrid's default Finder positions from the staged HFS+ bundle.

The synthetic (-1,-1) position is exposed as com.apple.FinderInfo on every
file, which codesign --strict rejects. Only edit the new, uncompressed image.
HFS+ layout: Apple TN1150, volume header and catalog file/folder records.
"""
from pathlib import Path
from struct import unpack_from
import sys


def u32(data, offset):
    return unpack_from(">I", data, offset)[0]


def u16(data, offset):
    return unpack_from(">H", data, offset)[0]


def positions(catalog, bundle):
    # First leaf and node size in the catalog B-tree header record.
    leaf, size = u32(catalog, 24), u16(catalog, 32)
    seen = set()
    folders = set()
    while leaf:
        start = leaf * size
        if leaf in seen or catalog[start + 8] != 0xff:
            raise ValueError("Unexpected HFS+ catalog leaf")
        seen.add(leaf)
        for index in range(1, u16(catalog, start + 10) + 1):
            key = start + u16(catalog, start + size - 2 * index)
            record = key + 2 + u16(catalog, key)
            kind = u16(catalog, record)
            if kind not in (1, 2):  # Only folder and file records have Finder info.
                continue
            parent = u32(catalog, key + 2)
            if parent not in folders and not (parent == 2 and catalog[key + 8:record] == bundle):
                continue
            if kind == 1:
                folders.add(u32(catalog, record + 8))
            yield record + 48 + 10
        leaf = u32(catalog, start)


def clean(image, bundle):
    # makehybrid -hfs creates an Apple partition map and one contiguous catalog.
    with image.open("r+b") as disk:
        disk.seek(1024)
        partition = disk.read(512)
        if partition[:2] != b"PM" or partition[48:58] != b"Apple_HFS\0":
            raise ValueError("Expected a makehybrid HFS+ image")
        base = u32(partition, 8) * 512
        disk.seek(base + 1024)
        header = disk.read(512)
        if header[:2] != b"H+" or u32(header, 284) != u32(header, 292):
            raise ValueError("Unexpected HFS+ catalog layout")
        block = u32(header, 40)
        offset = base + block * u32(header, 288)
        disk.seek(offset)
        catalog = disk.read(block * u32(header, 292))
        slots = list(positions(catalog, bundle.name.encode("utf-16-be")))
        if len(slots) != 1 + sum(1 for _ in bundle.rglob("*")):
            raise ValueError("Incomplete app in image")
        for pos in slots:
            if catalog[pos:pos + 4] == b"\xff" * 4:
                disk.seek(offset + pos)
                disk.write(bytes(4))


if __name__ == "__main__":
    clean(Path(sys.argv[1]), Path(sys.argv[2]))
