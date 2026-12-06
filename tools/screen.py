"""Prints a frame from GET /api/screen?display=0 (base64 of 72x16 RGB) as text: # bright, + dim, . off.
Run: python -I tools/screen.py <file with the base64 answer>
"""
import base64
import sys

data = base64.b64decode(open(sys.argv[1]).read().strip())
if len(data) != 72 * 16 * 3:
    sys.exit("unexpected frame size %d (not a 72x16 RGB frame)" % len(data))
for y in range(16):
    row = ""
    for x in range(72):
        i = (y * 72 + x) * 3
        s = data[i] + data[i + 1] + data[i + 2]
        row += "#" if s > 300 else ("+" if s > 60 else ".")
    print("%2d %s" % (y, row))
