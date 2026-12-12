"""Write just the two icon locations and window preferences for the read-only DMG.

Format reference: https://metacpan.org/dist/Mac-Finder-DSStore/view/DSStoreFormat.pod
"""
from pathlib import Path
import plistlib
from struct import pack
import sys


def words(*values):
    return pack(">" + "I" * len(values), *values)


def blob(name, key, data):
    if isinstance(data, dict):
        data = plistlib.dumps(data, fmt=plistlib.FMT_BINARY)
    return words(len(name)) + name.encode("utf-16be") + key + b"blob" + words(len(data)) + data


def icon(name, x):
    return blob(name, b"Iloc", words(x, 130, 0xffffffff, 0xffff0000))


records = [
    blob(".", b"bwsp", dict(WindowBounds="{{240, 180}, {560, 300}}", ShowStatusBar=False,
                           ShowSidebar=False, ShowToolbar=False, ShowPathbar=False, ShowTabView=False)),
    blob(".", b"icvp", dict(viewOptionsVersion=1, arrangeBy="none", iconSize=112.0, textSize=14.0,
                           labelOnBottom=True, showItemInfo=False, showIconPreview=True, backgroundType=0,
                           scrollPositionX=0.0, scrollPositionY=0.0, gridOffsetX=0.0, gridOffsetY=0.0,
                           gridSpacing=100.0)),
    words(1) + b"\0.vSrnlong" + words(1),
    words(1) + b"\0.vstltypeicnv",
    icon("Applications", 418),
    icon("GPU-Lounge.app", 142),
]

# One B-tree leaf. All offsets are relative to the end of the 4-byte version.
header = b"Bud1" + words(2048, 2048, 2048)
tree = words(2, 0, len(records), 1, 4096)
leaf = words(0, len(records)) + b"".join(records)
assert len(leaf) <= 4096

# Allocator, tree header and leaf. Low 5 bits hold log2(block size).
addresses = words(2048 | 11, 32 | 5, 4096 | 12).ljust(1024, b"\0")
directory = words(1) + b"\x04DSDB" + words(1)
free = b"".join(words(1, 1 << n) if 6 <= n <= 10 or 13 <= n <= 30 else words(0) for n in range(32))
allocator = words(3, 0) + addresses + directory + free
layout = header.ljust(32, b"\0") + tree
layout = layout.ljust(2048, b"\0") + allocator.ljust(2048, b"\0") + leaf.ljust(4096, b"\0")
Path(sys.argv[1]).write_bytes(words(1) + layout)
