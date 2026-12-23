#!/usr/bin/env python3
"""Bundle a primary DSO-510 app binary with zeromem0/apre-510 into one dual-boot .bin
for the FNIRSI USB bootloader (OK + Power -> drive "DSO-510").

Supports two hook modes:
  - Stock FNIRSI ARMCC/Keil firmware (default): mirrors apre-510's tools/make_update.py,
    patching the LDR r0,[pc,#n] / BX r0 literal targeting __main.
  - GCC-built firmware like jRossel0310/FNIRSIDSO510-Firmware (--vector-hook):
    patches vector table entry [1] (offset 0x04, Reset_Handler) to jump to APRE-510's
    t232_boot stub first, storing the original Reset_Handler in t232_fnirsi_main.

Usage:
    python bundle_dualboot.py APP_DSO-510_app.bin APRE-510_v0.49.bin \
        --vector-hook --out APP_DSO-510_dualboot.bin
"""
import argparse
import hashlib
import os
import struct
import sys
import zipfile
import zlib

APP_BASE = 0x08007000       # First byte after 28 KiB FNIRSI bootloader + cal page
FLASH_END = 0x08100000      # End of 1 MiB AT32F403A flash
BANK2 = 0x08080000          # Start of bank 2 (512 KiB mark)
SETTINGS_PAGE = 0x080FF800  # APRE-510 settings page (last 2 KiB)

TRIED_SHA256 = {
    "11d036e7e463a26f596a53dc1e5ee070aacf288cbde6678710dea2dcace9adec": "FNIRSI stock V2.2.1",
    "0afd2b1153f66920edfe763f714e3455751ee4d326d6dc852082a8e5c9394d28": "FNIRSI stock V2.0.5",
}


def fail(msg: str) -> None:
    raise SystemExit(f"bundle_dualboot: {msg}")


def read_app(path: str) -> tuple[bytes, str]:
    if path.lower().endswith(".zip"):
        with zipfile.ZipFile(path) as zf:
            names = [
                n for n in zf.namelist()
                if os.path.basename(n).upper().startswith("APP_") and n.lower().endswith(".bin")
            ]
            if len(names) != 1:
                fail(f"{path}: expected one APP_*.bin inside zip, found {names or 'none'}")
            return zf.read(names[0]), os.path.basename(names[0])
    with open(path, "rb") as f:
        return f.read(), os.path.basename(path)


def validate_app_header(app: bytes) -> tuple[int, int]:
    if b"T232BOOT" in app:
        fail("input app already contains a T232BOOT record (already bundled)")
    if len(app) < 8:
        fail("input app is too small for a Cortex-M vector table")
    sp, reset = struct.unpack_from("<II", app, 0)
    if (sp & 0xFFF00000) != 0x20000000:
        fail(f"invalid initial SP 0x{sp:08X} (expected SRAM 0x200xxxxx)")
    if not (reset & 1) or not (APP_BASE <= reset < APP_BASE + len(app)):
        fail(f"invalid Reset_Handler 0x{reset:08X} (not inside app)")
    return sp, reset


def find_armcc_main(app: bytes, reset: int) -> tuple[int, int]:
    pc = (reset & ~1) - APP_BASE
    for at in range(pc, min(pc + 0x80, len(app) - 4), 2):
        ldr, bx = struct.unpack_from("<HH", app, at)
        if (ldr & 0xFF00) == 0x4800 and bx == 0x4700:
            lit = ((at + 4) & ~3) + (ldr & 0xFF) * 4
            main_addr = struct.unpack_from("<I", app, lit)[0]
            if not (main_addr & 1) or not (APP_BASE <= main_addr < APP_BASE + len(app)):
                fail(f"jump at 0x{APP_BASE + at:08X} targets 0x{main_addr:08X}, outside app")
            return lit, main_addr
    fail(
        f"no ARMCC __main literal (LDR r0,[pc,#n]; BX r0) found in Reset_Handler at 0x{reset:08X}. "
        f"If this is a GCC firmware (e.g. jRossel0310/FNIRSIDSO510-Firmware), re-run with --vector-hook."
    )


def read_tester(tester: bytes) -> tuple[int, int, int, int | None]:
    at = tester.find(b"T232BOOT")
    if at < 0 or tester.find(b"T232BOOT", at + 1) >= 0 or (at % 4) != 0:
        fail("tester has no unique aligned T232BOOT record (not a flash_apre build)")
    link, boot, slot = struct.unpack_from("<III", tester, at + 8)
    base = link - at
    sp, reset = struct.unpack_from("<II", tester, 0)
    if (sp & 0xFFF00000) != 0x20000000 or not (base <= reset < base + len(tester)):
        fail("tester does not start with a valid vector table")
    if not (base <= boot < base + len(tester)):
        fail(f"tester entry t232_boot 0x{boot:08X} is outside 0x{base:08X}..0x{base + len(tester):08X}")
    if slot != 0xFFFFFFFF:
        fail("tester t232_fnirsi_main word is already patched")
    image = at + 24 if tester[at + 20:at + 24] == b"IMG1" else None
    if image is not None and struct.unpack_from("<II", tester, image) != (0xFFFFFFFF, 0xFFFFFFFF):
        fail("tester IMG1 length/CRC words are already patched")
    return base, boot, at + 16, image


def verify_apre_crc(img: bytes, base: int, slot: int, image: int) -> tuple[int, int]:
    """Mirror APRE-510 main.cpp imageCheck() byte-for-byte."""
    off = base - APP_BASE
    length, want_crc = struct.unpack_from("<II", img, off + image)
    buf = bytearray(img[off:off + length])
    buf[slot:slot + 4] = b"\xFF\xFF\xFF\xFF"
    buf[image:image + 8] = b"\xFF" * 8
    got_crc = zlib.crc32(buf) & 0xFFFFFFFF
    return got_crc, want_crc


def bundle(app: bytes, tester: bytes, vector_hook: bool) -> tuple[bytes, dict]:
    sp, reset = validate_app_header(app)
    base, boot, slot, image = read_tester(tester)

    if vector_hook:
        lit, orig_target = 0x04, reset
        hook_kind = "vector[1] Reset_Handler"
    else:
        lit, orig_target = find_armcc_main(app, reset)
        hook_kind = "ARMCC __main literal"

    app_end = APP_BASE + len(app)
    limit_bytes = base - APP_BASE
    if app_end > base:
        need = (app_end + 0xFFF) & ~0xFFF
        fail(
            f"primary app ends at 0x{app_end:08X} ({len(app)} bytes), past tester at 0x{base:08X} "
            f"(limit {limit_bytes} bytes / {limit_bytes // 1024} KiB).\n"
            f"In apre-510/platformio.ini set:\n"
            f"  board_build.flash_offset = 0x{need - 0x08000000:X}\n"
            f"  board_upload.offset_address = 0x{need:08X}\n"
            f"Then rebuild with `pio run` and re-run this script."
        )
    if base + len(tester) > SETTINGS_PAGE:
        fail(
            f"combined image ends at 0x{base + len(tester):08X}, overlapping APRE-510 settings page "
            f"at 0x{SETTINGS_PAGE:08X} (flash end 0x{FLASH_END:08X})"
        )

    img = bytearray(app)
    img += b"\xFF" * (base - app_end)
    img += tester

    struct.pack_into("<I", img, lit, boot | 1)
    struct.pack_into("<I", img, base - APP_BASE + slot, orig_target)
    patched = set(range(slot, slot + 4))
    crc = None
    if image is not None:
        crc = zlib.crc32(tester) & 0xFFFFFFFF
        struct.pack_into("<II", img, base - APP_BASE + image, len(tester), crc)
        patched |= set(range(image, image + 8))

    # Strict diff verification
    app_diff = [i for i in range(len(app)) if img[i] != app[i]]
    if not app_diff or not set(app_diff) <= set(range(lit, lit + 4)):
        fail(f"unexpected changes in primary app at offsets {app_diff[:8]}")
    t_slice = bytes(img[base - APP_BASE:])
    t_diff = [i for i in range(len(tester)) if t_slice[i] != tester[i]]
    if not set(t_diff) <= patched:
        fail(f"unexpected changes in tester at offsets {t_diff[:8]}")
    if image is not None:
        got_crc, want_crc = verify_apre_crc(bytes(img), base, slot, image)
        if got_crc != want_crc:
            fail(f"internal CRC-32 check mismatch: got 0x{got_crc:08X}, want 0x{want_crc:08X}")

    return bytes(img), {
        "sp": sp,
        "reset": reset,
        "hook_kind": hook_kind,
        "literal": APP_BASE + lit,
        "orig_target": orig_target,
        "boot": boot | 1,
        "app_end": app_end,
        "limit_bytes": limit_bytes,
        "headroom_bytes": base - app_end,
        "base": base,
        "end": base + len(tester),
        "crc": crc,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Bundle DSO-510 primary app + APRE-510 dual-boot image")
    ap.add_argument("app", help="Primary APP_*.bin (or stock .zip)")
    ap.add_argument("tester", help="APRE-510 flash_apre .bin (e.g. bin/APRE-510_v0.49.bin)")
    ap.add_argument("--vector-hook", action="store_true",
                    help="Hook vector table Reset_Handler at 0x08007004 (required for GCC-built firmware)")
    ap.add_argument("--out", "-o", required=True, help="Output dual-boot .bin path")
    args = ap.parse_args()

    app, _ = read_app(args.app)
    with open(args.tester, "rb") as f:
        tester = f.read()

    img, info = bundle(app, tester, args.vector_hook)
    sha = hashlib.sha256(app).hexdigest()

    print(f"Primary app : 0x{APP_BASE:08X}..0x{info['app_end']:08X}  ({len(app):,} B / {len(app)/1024:.1f} KiB)")
    print(f"Boundary    : 0x{info['base']:08X}  limit {info['limit_bytes'] // 1024} KiB, "
          f"headroom {info['headroom_bytes']:,} B ({info['headroom_bytes']/1024:.1f} KiB)")
    print(f"App SHA-256 : {sha[:16]}... ({TRIED_SHA256.get(sha, 'UNTESTED on hardware - keep recovery .bin!')})")
    print(f"Hook ({info['hook_kind']}):")
    print(f"  0x{info['literal']:08X}: 0x{info['orig_target']:08X} -> 0x{info['boot']:08X} (t232_boot)")
    print(f"APRE-510    : 0x{info['base']:08X}..0x{info['end']:08X}  ({len(tester):,} B / {len(tester)/1024:.1f} KiB)")
    if info["crc"] is not None:
        print(f"APRE CRC-32 : 0x{info['crc']:08X} (verified against imageCheck() logic)")
    if info["end"] > BANK2:
        print(f"Flash bank  : spans past 0x{BANK2:08X} into Bank 2 (requires 1 MiB AT32F403A)")
    print(f"Settings gap: {SETTINGS_PAGE - info['end']:,} B free before APRE settings page 0x{SETTINGS_PAGE:08X}")

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "wb") as f:
        f.write(img)
    print(f"Wrote       : {args.out} ({len(img):,} B, sha256 {hashlib.sha256(img).hexdigest()[:16]}...)")


if __name__ == "__main__":
    main()
