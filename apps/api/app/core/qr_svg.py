"""Zero-dependency ISO/IEC 18004 QR Code SVG encoder (Byte mode, ECC-M, Versions 1–6)."""

from __future__ import annotations

import html

# GF(256) with primitive polynomial 0x11D
_GF_EXP = [0] * 512
_GF_LOG = [0] * 256
_x = 1
for _i in range(255):
    _GF_EXP[_i] = _x
    _GF_LOG[_x] = _i
    _x <<= 1
    if _x & 0x100:
        _x ^= 0x11D
for _i in range(255, 512):
    _GF_EXP[_i] = _GF_EXP[_i - 255]

# (version, data_codewords, ec_per_block, num_blocks, alignment_positions) for ECC Level M
_VERSION_SPECS_M = [
    (1, 16, 10, 1, ()),
    (2, 28, 16, 1, (6, 18)),
    (3, 44, 26, 1, (6, 22)),
    (4, 64, 18, 2, (6, 26)),
    (5, 86, 24, 2, (6, 30)),
    (6, 108, 16, 4, (6, 34)),
]


def _gf_mul(a: int, b: int) -> int:
    if a == 0 or b == 0:
        return 0
    return _GF_EXP[_GF_LOG[a] + _GF_LOG[b]]


def _rs_generator(degree: int) -> list[int]:
    poly = [1]
    for i in range(degree):
        nxt = [0] * (len(poly) + 1)
        root = _GF_EXP[i]
        for j, coeff in enumerate(poly):
            nxt[j] ^= coeff
            nxt[j + 1] ^= _gf_mul(coeff, root)
        poly = nxt
    return poly


def _rs_ec(data: bytes | list[int], ec_count: int) -> list[int]:
    gen = _rs_generator(ec_count)
    res = [0] * ec_count
    for b in data:
        factor = b ^ res[0]
        res = res[1:] + [0]
        if factor:
            for j in range(ec_count):
                res[j] ^= _gf_mul(gen[j + 1], factor)
    return res


def _choose_version(byte_len: int) -> tuple[int, int, int, int, tuple[int, ...]]:
    for spec in _VERSION_SPECS_M:
        if byte_len <= spec[1] - 2:
            return spec
    raise ValueError(f"QR payload too long ({byte_len} bytes; max 106 for Version 6-M)")


def _encode_data(raw: bytes, data_cw: int) -> bytes:
    bits: list[int] = []

    def push(val: int, length: int) -> None:
        for i in range(length - 1, -1, -1):
            bits.append((val >> i) & 1)

    push(0b0100, 4)  # Byte mode
    push(len(raw), 8)
    for b in raw:
        push(b, 8)
    rem = data_cw * 8 - len(bits)
    push(0, min(4, max(0, rem)))
    while len(bits) % 8:
        bits.append(0)
    out = bytearray()
    for i in range(0, len(bits), 8):
        v = 0
        for j in range(8):
            v = (v << 1) | bits[i + j]
        out.append(v)
    pad = 0
    while len(out) < data_cw:
        out.append(0xEC if pad == 0 else 0x11)
        pad ^= 1
    return bytes(out)


def _interleave(data: bytes, data_cw: int, ec_per_block: int, blocks: int) -> bytes:
    block_size = data_cw // blocks
    d_blocks = [data[b * block_size : (b + 1) * block_size] for b in range(blocks)]
    e_blocks = [_rs_ec(blk, ec_per_block) for blk in d_blocks]
    out = bytearray()
    for i in range(block_size):
        for blk in d_blocks:
            out.append(blk[i])
    for i in range(ec_per_block):
        for blk in e_blocks:
            out.append(blk[i])
    return bytes(out)


def _format_bits(mask: int) -> int:
    data = (0b00 << 3) | (mask & 0x7)  # ECC Level M = 00
    rem = data << 10
    for i in range(14, 9, -1):
        if (rem >> i) & 1:
            rem ^= 0x537 << (i - 10)
    return ((data << 10) | rem) ^ 0x5412


def _draw_finder(mods: list[list[bool]], func: list[list[bool]], row: int, col: int) -> None:
    n = len(mods)
    for dr in range(-1, 8):
        for dc in range(-1, 8):
            r, c = row + dr, col + dc
            if 0 <= r < n and 0 <= c < n:
                outer = 0 <= dr <= 6 and 0 <= dc <= 6 and (dr in (0, 6) or dc in (0, 6))
                inner = 2 <= dr <= 4 and 2 <= dc <= 4
                mods[r][c] = outer or inner
                func[r][c] = True


def _draw_alignment(mods: list[list[bool]], func: list[list[bool]], row: int, col: int) -> None:
    for dr in range(-2, 3):
        for dc in range(-2, 3):
            mods[row + dr][col + dc] = max(abs(dr), abs(dc)) != 1
            func[row + dr][col + dc] = True


def _draw_format(mods: list[list[bool]], func: list[list[bool]], mask: int) -> None:
    n = len(mods)
    bits = _format_bits(mask)

    def bit(i: int) -> bool:
        return bool((bits >> i) & 1)

    for i in range(6):
        mods[8][i] = bit(i)
        func[8][i] = True
    mods[8][7] = bit(6)
    func[8][7] = True
    mods[8][8] = bit(7)
    func[8][8] = True
    mods[7][8] = bit(8)
    func[7][8] = True
    for i in range(9, 15):
        mods[14 - i][8] = bit(i)
        func[14 - i][8] = True
    for i in range(8):
        mods[8][n - 1 - i] = bit(i)
        func[8][n - 1 - i] = True
    for i in range(8, 15):
        mods[n - 15 + i][8] = bit(i)
        func[n - 15 + i][8] = True
    mods[n - 8][8] = True
    func[n - 8][8] = True


def _mask_cond(mask: int, r: int, c: int) -> bool:
    if mask == 0:
        return (r + c) % 2 == 0
    if mask == 1:
        return r % 2 == 0
    if mask == 2:
        return c % 3 == 0
    if mask == 3:
        return (r + c) % 3 == 0
    if mask == 4:
        return ((r // 2) + (c // 3)) % 2 == 0
    if mask == 5:
        return ((r * c) % 2) + ((r * c) % 3) == 0
    if mask == 6:
        return (((r * c) % 2) + ((r * c) % 3)) % 2 == 0
    return (((r + c) % 2) + ((r * c) % 3)) % 2 == 0


def _penalty(mods: list[list[bool]]) -> int:
    n = len(mods)
    score = 0
    for r in range(n):
        run = 1
        for c in range(1, n):
            if mods[r][c] == mods[r][c - 1]:
                run += 1
            else:
                if run >= 5:
                    score += 3 + (run - 5)
                run = 1
        if run >= 5:
            score += 3 + (run - 5)
    for c in range(n):
        run = 1
        for r in range(1, n):
            if mods[r][c] == mods[r - 1][c]:
                run += 1
            else:
                if run >= 5:
                    score += 3 + (run - 5)
                run = 1
        if run >= 5:
            score += 3 + (run - 5)
    for r in range(n - 1):
        for c in range(n - 1):
            v = mods[r][c]
            if mods[r][c + 1] == v and mods[r + 1][c] == v and mods[r + 1][c + 1] == v:
                score += 3
    dark = sum(1 for row in mods for cell in row if cell)
    pct = (dark * 100.0) / (n * n)
    score += int(abs(pct - 50.0) // 5) * 10
    return score


def encode_qr_matrix(text: str) -> list[list[bool]]:
    raw = text.encode("utf-8")
    version, data_cw, ec_per_block, blocks, align = _choose_version(len(raw))
    size = 17 + version * 4
    stream = _interleave(_encode_data(raw, data_cw), data_cw, ec_per_block, blocks)

    base = [[False] * size for _ in range(size)]
    func = [[False] * size for _ in range(size)]
    _draw_finder(base, func, 0, 0)
    _draw_finder(base, func, 0, size - 7)
    _draw_finder(base, func, size - 7, 0)
    for i in range(8, size - 8):
        base[6][i] = i % 2 == 0
        func[6][i] = True
        base[i][6] = i % 2 == 0
        func[i][6] = True
    for ar in align:
        for ac in align:
            if (ar == 6 and ac == 6) or (ar == 6 and ac == size - 7) or (ar == size - 7 and ac == 6):
                continue
            _draw_alignment(base, func, ar, ac)
    _draw_format(base, func, 0)

    total_bits = len(stream) * 8
    bit_idx = 0
    upward = True
    right = size - 1
    while right >= 1:
        if right == 6:
            right = 5
        for vert in range(size):
            r = (size - 1 - vert) if upward else vert
            for j in range(2):
                c = right - j
                if not func[r][c]:
                    dark = False
                    if bit_idx < total_bits:
                        dark = bool((stream[bit_idx >> 3] >> (7 - (bit_idx & 7))) & 1)
                    base[r][c] = dark
                    bit_idx += 1
        upward = not upward
        right -= 2

    best_score = 10**9
    best = base
    for mask in range(8):
        cand = [row[:] for row in base]
        for r in range(size):
            for c in range(size):
                if not func[r][c] and _mask_cond(mask, r, c):
                    cand[r][c] = not cand[r][c]
        _draw_format(cand, func, mask)
        sc = _penalty(cand)
        if sc < best_score:
            best_score = sc
            best = cand
    return best


def qr_svg_markup(token: str, size: int = 160, margin: int = 4) -> str:
    matrix = encode_qr_matrix((token or "EL-INVALID")[:100])
    count = len(matrix)
    total = count + margin * 2
    rects = [
        f'<rect x="{c + margin}" y="{r + margin}" width="1" height="1"/>'
        for r in range(count)
        for c in range(count)
        if matrix[r][c]
    ]
    safe_label = html.escape(token[:40], quote=True)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {total} {total}" '
        f'width="{size}" height="{size}" role="img" aria-label="QR {safe_label}" '
        f'shape-rendering="crispEdges">'
        f'<rect width="{total}" height="{total}" fill="#ffffff"/>'
        f'<g fill="#18130e">{"".join(rects)}</g></svg>'
    )
