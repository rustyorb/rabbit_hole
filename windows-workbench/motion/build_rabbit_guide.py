"""Builds the rabbit guide's animation in AniCraft and exports the sprite sheet the page plays.

    python -X utf8 motion/build_rabbit_guide.py            # rebuild rabbit-guide.anicraft, then export
    python -X utf8 motion/build_rabbit_guide.py --export   # export only, after editing the file in AniCraft

What it makes:
    motion/rabbit-guide.anicraft        the animation; open it in AniCraft to see it on a timeline
    web/assets/rabbit-guide.png         the sprite sheet web/guide.js plays: 100 x 124 cells at twice the
                                        size, 12 to a row. The clip table printed here is the one in guide.js.
    motion/rabbit-guide-preview.gif     every clip in a row, for a quick look

The bunny is the approved wordmark bunny cut into three parts: body, left ear, right ear. Every visible
edge is a segment of the supplied path, copied as it is; only the hidden joins are new. Each clip starts
and ends on the rest pose, which is the logo shape.

Needs AniCraft's command line (ANICRAFT_CLI, or the launcher's default install place) and Pillow.
"""
import json
import math
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(os.path.dirname(HERE), "web")
CLI = os.environ.get("ANICRAFT_CLI", "C:/Program Files/ArtCraft/AniCraft/anicraft-cli.exe")
MASTER = os.path.join(WEB, "assets", "rabbit-hole-wordmark-bunny.svg")
DOC = os.path.join(HERE, "rabbit-guide.anicraft")
SHEET = os.path.join(WEB, "assets", "rabbit-guide.png")
PREVIEW = os.path.join(HERE, "rabbit-guide-preview.gif")

ORANGE = "#f15a24"
VIEW = (428.47, -0.00786, 57.84389, 99.29786)   # the bunny SVG's viewBox
K = 60 / VIEW[2]                                # stage units are the page's CSS pixels: he stands 60 wide
STAGE = (100, 124)                              # one cell, with room for the ears to swing
AT = (12, 16)                                   # where the bunny's top left corner sits in the cell
FPS, COLUMNS, SCALE = 24, 12, 2


# --- the three parts ---------------------------------------------------------------------------

def parse(d):
    """SVG path data -> subpaths, each a list of absolute cubic segments (p0, c1, c2, p1)."""
    tokens = re.findall(r"[MmLlCcSsZz]|-?(?:\d+\.?\d*|\.\d+)", d)
    subs, i, cmd, cur, start, last_c2 = [], 0, None, (0, 0), (0, 0), None

    def num():
        nonlocal i
        i += 1
        return float(tokens[i - 1])

    while i < len(tokens):
        if tokens[i].isalpha():
            cmd = tokens[i]
            i += 1
            if cmd in "Zz":
                cur, last_c2 = start, None
                continue
        ox, oy = cur if cmd.islower() else (0, 0)
        kind = cmd.upper()
        if kind == "M":
            cur = start = (ox + num(), oy + num())
            subs.append([])
            last_c2, cmd = None, "l" if cmd.islower() else "L"
        elif kind == "L":
            p = (ox + num(), oy + num())
            subs[-1].append((cur, cur, p, p))
            cur, last_c2 = p, None
        else:
            if kind == "C":
                c1 = (ox + num(), oy + num())
            else:  # S: the first handle mirrors the one before
                c1 = (2 * cur[0] - last_c2[0], 2 * cur[1] - last_c2[1]) if last_c2 else cur
            c2, p = (ox + num(), oy + num()), (ox + num(), oy + num())
            subs[-1].append((cur, c1, c2, p))
            cur, last_c2 = p, c2
    return subs


def parts():
    """Each part as (path data about its pivot, the pivot on the stage), in stage units."""
    d = re.search(r' d="([^"]+)"', open(MASTER, encoding="utf-8").read()).group(1)
    outer, left_hole, belly, right_slot = parse(d)
    right_a, right_b = outer[20][3], outer[4][3]      # where the right ear's two edges meet the body
    left_a, left_b = outer[8][0], outer[16][3]        # the same for the left ear
    pivots = {
        "body": ((VIEW[0] + VIEW[2] / 2), outer[18][3][1]),                       # under his feet
        "ear_l": ((left_a[0] + left_b[0]) / 2, (left_a[1] + left_b[1]) / 2),      # the ear's root
        "ear_r": ((right_a[0] + right_b[0]) / 2, (right_a[1] + right_b[1]) / 2),
    }

    def write(segments, pivot, move=True):
        def at(p):
            return f"{(p[0] - pivot[0]) * K:.3f},{(p[1] - pivot[1]) * K:.3f}"
        out = [f"M{at(segments[0][0])}"] if move else []
        for p0, c1, c2, p1 in segments:
            out.append(f"L{at(p1)}" if c1 == p0 and c2 == p1 else f"C{at(c1)} {at(c2)} {at(p1)}")
        return "".join(out)

    def tab(a, b, pivot):
        # A rounded tab from a to b that dips into the body, so a turned ear never opens a gap.
        return write([(a, (a[0], a[1] + 6.5), (b[0], b[1] + 6.5), b)], pivot, move=False) + "Z"

    def line(a, b):
        return (a, a, b, b)

    data = {
        "ear_r": write(outer[21:23] + outer[0:5], pivots["ear_r"]) + tab(right_b, right_a, pivots["ear_r"])
                 + write(right_slot, pivots["ear_r"]) + "Z",
        "ear_l": write(outer[8:17], pivots["ear_l"]) + tab(left_b, left_a, pivots["ear_l"])
                 + write(left_hole, pivots["ear_l"]) + "Z",
        # The body's own top shows between the ears; under each ear it runs straight across.
        "body": write(outer[17:21] + [line(right_a, right_b)] + outer[5:8] + [line(left_a, left_b)], pivots["body"])
                + "Z" + write(belly, pivots["body"]) + "Z",
    }
    place = lambda p: ((p[0] - VIEW[0]) * K + AT[0], (p[1] - VIEW[1]) * K + AT[1])
    return {name: (data[name], place(pivots[name])) for name in ("body", "ear_l", "ear_r")}, d


# --- the poses ---------------------------------------------------------------------------------
# A pose: the body's squash (sx, sy) and lean (tilt, degrees, clockwise) about his feet, a lift off
# the ground, and how far each ear has turned from where the logo has it (el, er; clockwise).

def pose(sx=1, sy=1, tilt=0, lift=0, el=0, er=0):
    return {"sx": sx, "sy": sy, "tilt": tilt, "lift": lift, "el": el, "er": er}


REST = pose()

# One hop to the right. Frames 0-4 are the crouch, 4-14 the time in the air, 14-24 the landing; the
# page stretches the first two over the length of the jump and plays the landing at its own speed.
# The ears lag behind the body: back as he launches, forward as he lands, then they swing to rest.
HOP = [
    (0, REST, "QuadOut"),
    (2, pose(1.04, .95, tilt=-2, el=-5, er=-6), "QuadOut"),
    (4, pose(1.08, .89, tilt=-4, el=-10, er=-12), "QuadIn"),      # crouched, leaning away from the jump
    (6, pose(.93, 1.09, tilt=6, el=-22, er=-30), "QuadOut"),      # launched: stretched, ears streaming back
    (9, pose(.98, 1.03, tilt=2, el=-9, er=-13), "QuadInOut"),     # the top of the arc: ears catching up
    (12, pose(.96, 1.05, tilt=-3, el=6, er=-16), "QuadIn"),       # falling: ears lifted by the air
    (14, pose(.97, 1.04, tilt=-2, el=4, er=-10), "QuadOut"),      # feet touch
    (16, pose(1.10, .86, tilt=2, el=14, er=16), "QuadOut"),       # the squash; the ears are still coming
    (18, pose(1.02, .97, tilt=1, el=22, er=26), "QuadInOut"),     # ears thrown forward
    (20, pose(.98, 1.03, tilt=0, el=-8, er=-10), "QuadInOut"),    # the body rebounds, the ears swing back
    (22, pose(1.005, .995, tilt=0, el=3, er=4), "QuadInOut"),
    (24, REST, "Linear"),
]
# An ear flick while he stands and waits.
TWITCH = [
    (0, REST, "QuadOut"),
    (2, pose(er=-15), "QuadInOut"),
    (4, pose(er=5, el=3), "QuadInOut"),
    (6, pose(er=-11, el=-6), "QuadInOut"),
    (9, pose(1.01, .99, er=3, el=4), "QuadInOut"),
    (12, pose(er=-1, el=-2), "QuadInOut"),
    (15, REST, "Linear"),
    (19, REST, "Linear"),
]
# Thinking: the ears scissor one way and the other while he rocks on his feet. It loops.
THINK = [
    (0, REST, "QuadInOut"),
    (8, pose(1.02, .98, tilt=-3, lift=0, el=9, er=-13), "QuadInOut"),
    (16, pose(.99, 1.02, tilt=0, lift=2, el=-2, er=2), "QuadInOut"),
    (24, pose(1.02, .98, tilt=3, lift=0, el=-10, er=11), "QuadInOut"),
    (31, pose(.995, 1.01, tilt=.4, lift=.5, el=-1, er=1), "Linear"),
]


def mirrored(keys):
    return [(f, {**p, "tilt": -p["tilt"], "el": -p["el"], "er": -p["er"]}, e) for f, p, e in keys]


CLIPS = [("hop_r", HOP), ("hop_l", mirrored(HOP)), ("twitch", TWITCH), ("think", THINK)]


def transforms(p, rest):
    """Where each part's pivot goes, and how the part is turned and scaled, for a pose."""
    fx, fy = rest["body"]
    turn = math.radians(p["tilt"])
    out = {"body": dict(x=fx, y=fy - p["lift"], sx=p["sx"], sy=p["sy"], rotation=p["tilt"])}
    for name, own in (("ear_l", p["el"]), ("ear_r", p["er"])):
        # The ear's root rides on the body: squashed with it, then leaned with it.
        vx, vy = (rest[name][0] - fx) * p["sx"], (rest[name][1] - fy) * p["sy"]
        out[name] = dict(x=fx + vx * math.cos(turn) - vy * math.sin(turn),
                         y=fy - p["lift"] + vx * math.sin(turn) + vy * math.cos(turn),
                         sx=1, sy=1, rotation=p["tilt"] + own)
    return out


# --- AniCraft ----------------------------------------------------------------------------------

class AniCraft:
    """`anicraft-cli serve`: one JSON command per line in, one answer per line out."""

    def __init__(self, document=None):
        self.engine = subprocess.Popen([CLI, "serve"] + ([document] if document else []), stdin=subprocess.PIPE,
                                       stdout=subprocess.PIPE, text=True, encoding="utf-8")
        self.sent = 0
        self.engine.stdout.readline()   # its hello line

    def __call__(self, command, **params):
        self.sent += 1
        self.engine.stdin.write(json.dumps({"id": self.sent, "cmd": command, "params": params}) + "\n")
        self.engine.stdin.flush()
        answer = json.loads(self.engine.stdout.readline())
        if not answer.get("ok"):
            raise SystemExit(f"AniCraft refused {command} {params}: {answer.get('error')}")
        return answer.get("result")

    def close(self):
        self.engine.stdin.write('{"cmd": "quit"}\n')
        self.engine.stdin.flush()
        self.engine.wait(timeout=20)


def slash(path):
    return path.replace(os.sep, "/")


def build():
    shapes, _ = parts()
    rest = {name: pivot for name, (_, pivot) in shapes.items()}
    ani = AniCraft()
    ani("file.new", width=STAGE[0], height=STAGE[1], fps=FPS)
    ani("doc.set_stage", background="#080807")
    ani("layer.rename", name="clips")       # the layer a new file starts with carries the clip names
    layers = {}
    for name in ("body", "ear_l", "ear_r"):
        data, (px, py) = shapes[name]
        ani("layer.new", name=name)
        ani("draw.path", d=data, fill=ORANGE, stroke=None, object=True)
        ani("modify.transform", a=1, b=0, c=0, d=1, e=px, f=py)
        x0, y0, x1, y1 = ani("frames.artwork", first=0, last=0)["items"][-1]["bounds"]
        made = ani("modify.convert_to_symbol", name=name)
        layers[name] = made["layer"]
        # A new symbol's origin is the centre of its artwork. Slide the artwork inside it so the origin
        # is the pivot (the ear's root, his feet): turning the instance then turns it about that point.
        ani("symbol.edit", id=made["instance"])
        ani("edit.select_all")
        ani("element.translate", dx=(x0 + x1) / 2 - px, dy=(y0 + y1) / 2 - py)
        ani("symbol.exit", all=True)
        ani("layer.select", layer=made["layer"], select=True)
        ani("element.set_transform", x=px, y=py)
    clips_layer = next(layer["id"] for layer in ani("doc.info")["layers"] if layer["name"] == "clips")

    table, start = {}, 0
    for clip, keys in CLIPS:
        length = keys[-1][0] + 1
        table[clip] = [start, length]
        if start:
            ani("timeline.insert_blank_keyframe", layer=clips_layer, frame=start)
        ani("timeline.set_label", layer=clips_layer, frame=start, label=clip)
        for at, p, _ in keys:
            frame = start + at
            for name, values in transforms(p, rest).items():
                if frame:
                    ani("timeline.insert_keyframe", layer=layers[name], frame=frame)
                ani("timeline.goto", frame=frame)
                ani("layer.select", layer=layers[name], select=True)
                ani("element.set_transform", **values)
        for (at, _, easing), (after, _, _) in zip(keys, keys[1:]):
            for name in layers:
                ani("timeline.create_tween", layer=layers[name], frame=start + at, easing=easing)
        start += length
    ani("timeline.insert_frame", layer=clips_layer, frame=start - 1)   # the name layer runs to the end
    ani("timeline.goto", frame=0)
    ani("file.save_as", path=slash(DOC), confirm=True)
    ani.close()
    return table


def export():
    ani = AniCraft(slash(DOC))
    info = ani("doc.info")
    ani("file.export_gif", path=slash(PREVIEW), scale=3, loop=True, confirm=True)
    sheet = ani("file.export_sprite_sheet", path=slash(SHEET), scale=SCALE, columns=COLUMNS, padding=0,
                background=False, confirm=True)
    ani.close()
    os.remove(os.path.splitext(SHEET)[0] + ".json")   # the frame map: the cells are a plain grid, the page counts them
    slim(SHEET)
    return info, sheet


def slim(path):
    """He is one flat colour, so the sheet is stored as that colour at 256 strengths: the same pixels, a third the size."""
    from PIL import Image
    image = Image.open(path).convert("RGBA")
    colours = {rgba[:3] for _, rgba in image.getcolors(1 << 16) if rgba[3]}
    if len(colours) != 1:
        return
    flat = image.getchannel("A").copy()
    flat.putpalette(list(colours.pop()) * 256)
    flat.save(path, optimize=True, transparency=bytes(range(256)))


if __name__ == "__main__":
    if "--export" not in sys.argv:
        for clip, (first, length) in build().items():
            print(f"{clip}: frames {first} to {first + length - 1}")
    info, sheet = export()
    print(f"{info['frames']} frames at {info['stage']['fps']} fps -> {sheet['written']} "
          f"({sheet['width']} x {sheet['height']}, {sheet['columns']} columns)")
