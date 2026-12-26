"""Draws src/fonts/slotly-one*.ttf: a "1" with a flag, to sit beside Routed Gothic.

Routed Gothic's 1 is a bare stroke, like most drafting lettering, so "P11" reads as "PII". This one is constructed
from two round-ended strokes with the same pen (96 units), height (736) and width (672) as the other digits, so
figures also line up in columns. Needs fonttools: python3 tools/make-digit-one.py
"""
from math import atan2, cos, pi, sin
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

R, TOP, WIDTH, OUT = 48, 688, 672, Path(__file__).resolve().parent.parent / "src/fonts"


def stroke(pen, a, b):
    """A line from a to b with round ends (each end four quadratic arcs)."""
    t, q = atan2(b[1] - a[1], b[0] - a[0]), R / cos(pi / 8)
    at = lambda p, angle, r: (round(p[0] + r * cos(angle)), round(p[1] + r * sin(angle)))
    end = lambda p, start: [at(p, start - pi / 8 * k, q) for k in (1, 3, 5, 7)] + [at(p, start - pi, R)]
    pen.moveTo(at(a, t + pi / 2, R))
    pen.lineTo(at(b, t + pi / 2, R))
    pen.qCurveTo(*end(b, t + pi / 2))
    pen.lineTo(at(a, t - pi / 2, R))
    pen.qCurveTo(*end(a, t - pi / 2))
    pen.closePath()


def make(name, style, slant):
    lean = (lambda x, y: (x - 64 + slant * (y - R), y)) if slant else (lambda x, y: (x, y))
    pen, empty = TTGlyphPen(None), TTGlyphPen(None)
    stroke(pen, lean(400, R), lean(400, TOP))
    stroke(pen, lean(232, 552), lean(400, TOP))
    one = pen.glyph()
    one.flags[0] |= 0x40  # overlapping contours
    fb = FontBuilder(1024, isTTF=True)
    fb.setupGlyphOrder([".notdef", "one"])
    fb.setupCharacterMap({0x31: "one"})
    fb.setupGlyf({".notdef": empty.glyph(), "one": one})
    glyf = fb.font["glyf"]
    fb.setupHorizontalMetrics({".notdef": (WIDTH, 0), "one": (WIDTH, glyf["one"].xMin)})
    fb.setupHorizontalHeader(ascent=1277, descent=-380)
    fb.setupNameTable({"familyName": "Slotly One", "styleName": style})
    fb.setupOS2(sTypoAscender=832, sTypoDescender=-192, usWinAscent=1277, usWinDescent=380)
    fb.setupPost()
    fb.save(OUT / name)


make("slotly-one.ttf", "Regular", 0)
make("slotly-one-half-italic.ttf", "Italic", 0.2)
